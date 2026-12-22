/**
 * Handing a file to an agent from the web UI (#270).
 *
 * Save the bytes on the agent's own host, then tell the agent where they are.
 * See lib/agent-uploads for why a path rather than the bytes, and why not the
 * agent's working directory.
 *
 * The prompt is delivered through `sendChatMessage`, deliberately, rather than
 * a fresh `sendKeys`. That path carries the bare-shell guard added in 0.37.14 —
 * so if the agent's program never started, the path is NOT typed at a shell
 * that would try to execute it. Pasting a screenshot into a broken agent should
 * say why, not run `/Users/…/pasted_2026-09-04.png` as a command.
 */

import { getAgent } from '@/lib/agent-registry'
import { isSelf } from '@/lib/hosts-config'
import { peerAuth } from '@/lib/host-sync'
import { sendChatMessage } from '@/services/agents-chat-service'
import { isRemoteAgent, remoteClientFor, RemoteAgentError } from '@/lib/remote-agent-client'
import { computeDigest } from '@/lib/amp-attachments'
import {
  checkUpload,
  isRejection,
  promptFor,
  storeUpload,
  type StoredUpload,
} from '@/lib/agent-uploads'
import {
  invalidRequest,
  notFound,
  serviceError,
  type ServiceResult,
} from '@/services/service-errors'

export interface IncomingFile {
  filename?: string | null
  contentType?: string | null
  bytes: Buffer
}

export interface UploadOutcome {
  success: true
  files: Array<{ path: string; filename: string; size: number }>
  /** Whether the agent was actually told. False when it has no live session. */
  announced: boolean
  /** Why it was not announced, when it was not. */
  announceError?: string
}

/**
 * Store files for an agent and tell it they are there.
 *
 * Storing and announcing are separate outcomes on purpose. A file can land
 * safely while the agent cannot be told — no session, or a program that never
 * started — and reporting that as plain success would be the same unearned
 * claim this codebase has been removing all week. The caller gets both facts.
 */
export async function uploadFilesToAgent(
  agentId: string,
  files: IncomingFile[]
): Promise<ServiceResult<UploadOutcome>> {
  if (!files || files.length === 0) {
    return invalidRequest('No files provided')
  }
  if (files.length > 10) {
    return invalidRequest('At most 10 files at a time')
  }

  const agent = getAgent(agentId)
  if (!agent) return notFound('Agent', agentId)

  const remote = isRemoteAgent(agent)
  const stored: StoredUpload[] = []
  for (const file of files) {
    const declared = { filename: file.filename, contentType: file.contentType }
    // A remote agent reads its own machine's disk: check the file here, then save it there (below)
    const result = remote ? checkUpload(file.bytes, declared) : storeUpload(agentId, file.bytes, declared)
    if (isRejection(result)) {
      // Refuse the whole batch rather than half of it. A partial upload leaves
      // the agent told about some files and not others, and the person has no
      // way to tell which.
      return serviceError('invalid_request', `${file.filename || 'file'}: ${result.reason}`, 400)
    }
    stored.push({ path: '', size: file.bytes.length, digest: computeDigest(file.bytes), ...result })
  }

  if (remote) {
    try {
      const client = remoteClientFor(agent)
      for (const [i, s] of stored.entries()) {
        const { path } = await client.upload(s.filename, files[i].bytes)
        // It is typed into the agent's prompt, between quotes
        if (typeof path !== 'string' || !/^\/[^"\x00-\x1f\x7f]{1,1000}$/.test(path)) throw new RemoteAgentError('the agent machine did not say where it saved the file', 'response')
        s.path = path
        s.filename = path.slice(path.lastIndexOf('/') + 1)
      }
    } catch (err) {
      const tooOld = err instanceof RemoteAgentError && err.status === 404
      console.warn(`[Agent Files] ${agent.name || agentId}: ${(err as Error).message}`)
      return serviceError('internal_error', tooOld
        ? "This agent's machine cannot take files yet: its agent server must be updated. The files were not delivered."
        : "The agent's machine did not take the files. They were not delivered.", 503)
    }
  }

  const announce = await sendChatMessage(agentId, promptFor(stored))
  const announceFailed = !announce.data || (announce.status >= 400)

  return {
    data: {
      success: true,
      files: stored.map(s => ({ path: s.path, filename: s.filename, size: s.size })),
      announced: !announceFailed,
      ...(announceFailed
        ? {
            announceError:
              (announce.data as { message?: string } | undefined)?.message ||
              'The files were saved, but the agent could not be told about them.',
          }
        : {}),
    },
    status: 200,
  }
}

/**
 * POST /api/agents/{id}/files, for the Next route and the headless router: `body` is the request, or its bytes as a
 * Response. The bytes must land on the machine the agent runs on, so a request for a remote agent is sent there.
 */
export async function receiveUpload(agentId: string, body: { formData(): Promise<FormData> }): Promise<ServiceResult<any>> {
  try {
    const entries = (await body.formData()).getAll('files').filter((f): f is File => typeof f !== 'string')
    if (entries.length === 0) return invalidRequest('No files provided')

    const agent = getAgent(agentId)
    const isLocal = !agent?.hostId || isSelf(agent.hostId) || (agent?.hostUrl ? isSelf(agent.hostUrl) : false)
    if (!isLocal && agent?.hostUrl) {
      const proxied = new FormData()
      for (const f of entries) proxied.append('files', f, f.name)
      const res = await fetch(`${agent.hostUrl}/api/agents/${agentId}/files`, {
        method: 'POST', body: proxied, headers: peerAuth(agent.hostUrl), signal: AbortSignal.timeout(60_000),
      })
      return { data: await res.json().catch(() => ({})), status: res.status }
    }

    const files: IncomingFile[] = []
    for (const f of entries) {
      files.push({ filename: f.name || null, contentType: f.type || null, bytes: Buffer.from(await f.arrayBuffer()) })
    }
    return await uploadFilesToAgent(agentId, files)
  } catch (error) {
    console.error('[Agent Files] Error:', error)
    return serviceError('internal_error', error instanceof Error ? error.message : 'Unknown error', 500)
  }
}
