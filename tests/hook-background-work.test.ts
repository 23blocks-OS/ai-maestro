/**
 * F138: work an agent started in the background keeps it Working after its turn ends.
 * The sequence is the one measured on Claude Code 2.1.341 (a background `sleep 25`): Stop lists the shell as
 * running, Claude wakes the agent when it ends (UserPromptSubmit), and that turn's Stop lists none.
 */
import { describe, it, expect, afterEach } from 'vitest'
import { createReplay, claude, type Replay } from './helpers/hook-replay'

let r: Replay
afterEach(() => r?.cleanup())

const shell = { id: 'b1', type: 'shell', status: 'running', description: 'build', command: 'sleep 25' }

describe('background work (F138)', () => {
  it('stays Working while a background task runs, Ready after the turn that sees it end', async () => {
    r = createReplay()
    const out = await r.run([
      claude('UserPromptSubmit'),
      claude('Stop', { background_tasks: [shell] }),
      claude('Notification'), // idle_prompt a minute later: the job still runs
      claude('UserPromptSubmit'), // woken by the job's end
      claude('Stop', { background_tasks: [] }),
    ])
    expect(out.map(o => o.status)).toEqual(['active', 'active', 'active', 'active', 'idle'])
  })

  it('a batch after that Stop is a resume, so it drops the mark; a subagent batch keeps it (B056)', async () => {
    r = createReplay()
    const out = await r.run([
      claude('UserPromptSubmit'),
      claude('Stop', { background_tasks: [shell] }),
      { wait: 70_000 },
      claude('PostToolBatch', { agent_id: 'sub1' }),
      { wait: 5_000 },
      claude('PostToolBatch'),
    ])
    expect(out.map(o => [o.status, o.state?.background])).toEqual([
      ['active', undefined], ['active', 1], ['active', 1], ['active', undefined],
    ])
  })

  it('Yield waits inside the turn: it can take a message until its batch ends; other tools and subagents cannot', async () => {
    r = createReplay()
    const out = await r.run([
      claude('UserPromptSubmit'),
      claude('PreToolUse', { tool_name: 'Bash' }),
      claude('PreToolUse', { tool_name: 'Yield', agent_id: 'sub1' }),
      claude('PreToolUse', { tool_name: 'Yield' }),
      { wait: 5_000 },
      claude('PostToolBatch'),
      claude('Stop', { background_tasks: [] }),
    ])
    expect(out.map(o => [o.status, o.state?.background])).toEqual([
      ['active', undefined], ['active', undefined], ['active', undefined], ['active', 1], ['active', undefined], ['idle', undefined],
    ])
  })

  it('a finished task, or none, settles as before', async () => {
    r = createReplay()
    const out = await r.run([
      claude('UserPromptSubmit'),
      claude('Stop', { background_tasks: [{ ...shell, status: 'completed' }] }),
      claude('Notification'),
    ])
    expect(out.map(o => o.status)).toEqual(['active', 'idle', 'waiting_for_input'])
  })
})
