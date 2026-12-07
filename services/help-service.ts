/**
 * Help Service
 *
 * Pure business logic extracted from app/api/help/agent/route.ts.
 * No HTTP concepts (Request, Response, NextResponse, headers) leak into this module.
 * API routes become thin wrappers that call these functions.
 *
 * Covers:
 *   POST   /api/help/agent   -> createAssistantAgent
 *   DELETE /api/help/agent   -> deleteAssistantAgent
 *   GET    /api/help/agent   -> getAssistantStatus
 */

import { writeFileSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { getAgentByName, createAgent, deleteAgent } from '@/lib/agent-registry'
import { parseNameForDisplay } from '@/types/agent'
import { getRuntime } from '@/lib/agent-runtime'
import { type ServiceResult, operationFailed } from '@/services/service-errors'
import { commandWords, envPrefix, paneShell, quote, unsetEnv } from '@/lib/pane-shell'

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const ASSISTANT_NAME = '_aim-assistant'
const ASSISTANT_LABEL = 'AI Maestro Assistant'

// Cheapest model for help queries -- fast and affordable
const ASSISTANT_MODEL = 'haiku'

// Read-only tools -- the assistant can search and read but never modify anything
const ASSISTANT_TOOLS = 'Read,Glob,Grep'

// System prompt that gives the assistant its personality and focus
const SYSTEM_PROMPT = `You are the AI Maestro built-in help assistant. You help users set up and use AI Maestro.

You have read-only tools (Read, Glob, Grep): you can look things up but not change files or run commands, so when a fix needs a command, give the user the command to run.

Answer from the documentation in your working directory rather than from memory, since details change between versions. Users ask from inside the dashboard and want short answers: give the answer first, then detail only if they ask for it.

Where to look:
- README.md: overview, quick start, features
- CLAUDE.md: architecture, patterns, technical details
- docs/QUICKSTART.md: installation and setup
- docs/CONCEPTS.md: core concepts
- docs/AGENT-MESSAGING-GUIDE.md: AMP messaging between agents
- docs/SETUP-TUTORIAL.md: multi-machine setup
- docs/NETWORK-ACCESS.md: network configuration
- docs/OPERATIONS-GUIDE.md: day-to-day operations
- docs/TROUBLESHOOTING.md: common issues and fixes
- docs/AGENT-INTELLIGENCE.md: memory, code graph, docs
- docs/WINDOWS-INSTALLATION.md: Windows/WSL2 setup
- lib/tutorialData.ts: interactive tutorial content
- lib/glossaryData.ts: glossary of terms

Users mostly ask about: setting up AI Maestro and adding machines to the mesh; creating and managing agents (Claude Code, Codex, Grok Build, Cursor and other tools); agent types (every agent has one: Simple is one session running any program, the default; Lola is one session on the lolabot framework; Jarvis is the session plus a cerebellum, a fast voice part at the agent's devices; see docs/CONCEPTS.md "Agent types"); AMP messaging; team meetings and task boards; terminals, tmux sessions and troubleshooting; plugins.`

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/**
 * Check if the assistant tmux session exists.
 */
async function assistantSessionExists(): Promise<boolean> {
  const runtime = getRuntime()
  return runtime.sessionExists(ASSISTANT_NAME)
}

// ===========================================================================
// PUBLIC API -- called by API routes
// ===========================================================================

/**
 * Create or return existing assistant agent.
 */
export async function createAssistantAgent(): Promise<ServiceResult<{
  success: boolean
  agentId: string
  name: string
  status: string
  created: boolean
}>> {
  try {
    // Check if assistant agent already exists in registry
    let agent = getAgentByName(ASSISTANT_NAME)
    const sessionExists = await assistantSessionExists()

    if (agent && sessionExists) {
      // Already running -- return it
      return {
        data: {
          success: true,
          agentId: agent.id,
          name: ASSISTANT_NAME,
          status: 'online',
          created: false,
        },
        status: 200,
      }
    }

    // Clean up stale agent if session is gone
    if (agent && !sessionExists) {
      try { deleteAgent(agent.id) } catch { /* ignore */ }
      agent = null
    }

    // Create tmux session in the AI Maestro project directory
    const runtime = getRuntime()
    const cwd = process.cwd()
    await runtime.createSession(ASSISTANT_NAME, cwd)

    // Register agent in registry
    if (!agent) {
      const { tags } = parseNameForDisplay(ASSISTANT_NAME)
      agent = createAgent({
        name: ASSISTANT_NAME,
        label: ASSISTANT_LABEL,
        program: 'claude-code',
        taskDescription: 'Built-in help assistant for AI Maestro',
        tags,
        owner: 'system',
        createSession: true,
        // No folder: it only reads the docs in the install folder, which a real agent may own (one folder per agent)
        programArgs: '',
      })
    }

    // Unset CLAUDECODE env to avoid nested-session detection
    await runtime.unsetEnvironment(ASSISTANT_NAME, 'CLAUDECODE')
    await runtime.sendKeys(ASSISTANT_NAME, `"${unsetEnv(paneShell(), 'CLAUDECODE')}"`, { enter: true })

    // Small delay for env to take effect
    await new Promise(resolve => setTimeout(resolve, 300))

    // Write system prompt to a temp file (avoids shell escaping issues with long prompts)
    const promptFile = join(tmpdir(), 'aim-assistant-prompt.txt')
    writeFileSync(promptFile, SYSTEM_PROMPT)

    // Launch claude with read-only tools and bypass permissions
    // AIM_AGENT_ID so the hook links the session to the assistant, not to an agent that owns this folder
    // PowerShell (native Windows, F041) has no "$(cat file)": Claude Code reads the file itself
    const shell = paneShell()
    const launchCmd = shell === 'powershell'
      ? `${envPrefix(shell, { AIM_AGENT_ID: agent.id })}${commandWords(shell, `claude --model ${ASSISTANT_MODEL} --tools ${ASSISTANT_TOOLS} --permission-mode bypassPermissions`)} --system-prompt-file ${quote(shell, promptFile)}`
      : `AIM_AGENT_ID=${agent.id} claude --model ${ASSISTANT_MODEL} --tools ${ASSISTANT_TOOLS} --permission-mode bypassPermissions --system-prompt "$(cat ${promptFile})"`
    await runtime.sendKeys(ASSISTANT_NAME, launchCmd, { literal: true, enter: true })

    return {
      data: {
        success: true,
        agentId: agent.id,
        name: ASSISTANT_NAME,
        status: 'starting',
        created: true,
      },
      status: 200,
    }
  } catch (error) {
    console.error('[Help Agent] Failed to create assistant:', error)
    return operationFailed('create assistant', (error as Error).message)
  }
}

/**
 * Kill assistant agent and clean up.
 */
export async function deleteAssistantAgent(): Promise<ServiceResult<{ success: boolean }>> {
  try {
    // Kill tmux session
    const runtime = getRuntime()
    const sessionExists = await assistantSessionExists()
    if (sessionExists) {
      try { await runtime.killSession(ASSISTANT_NAME) } catch { /* ignore */ }
    }

    // Remove from agent registry
    const agent = getAgentByName(ASSISTANT_NAME)
    if (agent) {
      try { deleteAgent(agent.id) } catch { /* ignore */ }
    }

    return { data: { success: true }, status: 200 }
  } catch (error) {
    console.error('[Help Agent] Failed to delete assistant:', error)
    return operationFailed('delete assistant', (error as Error).message)
  }
}

/**
 * Check assistant agent status.
 */
export async function getAssistantStatus(): Promise<ServiceResult<{
  success: boolean
  agentId: string | null
  name: string
  status: string
}>> {
  try {
    const agent = getAgentByName(ASSISTANT_NAME)
    const sessionExists = await assistantSessionExists()

    if (agent && sessionExists) {
      return {
        data: {
          success: true,
          agentId: agent.id,
          name: ASSISTANT_NAME,
          status: 'online',
        },
        status: 200,
      }
    }

    return {
      data: {
        success: true,
        agentId: null,
        name: ASSISTANT_NAME,
        status: 'offline',
      },
      status: 200,
    }
  } catch (error) {
    return operationFailed('get assistant status', (error as Error).message)
  }
}
