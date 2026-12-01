/**
 * Every process-wide value AI Maestro keeps on globalThis, in one list. They live there because server.mjs (through
 * tsx) and Next load their own copies of the same modules in one process; a module-level variable would exist twice.
 * Three are declared next to their module (lib/agent.ts _agentRegistry, lib/host-hints.ts _hostHintBroadcaster,
 * services/shared-state.ts _sharedState). Add a new name here before using it; names only the private parts use are in types/private-globals.d.ts.
 *
 * `any` marks values whose type lives in a .mjs module or is cast at the point of use.
 */
/* eslint-disable no-var, @typescript-eslint/no-explicit-any */

/** A part loaded at startup that may be absent: every call goes through `?.` */
interface OptionalSpeakingSides {
  handle(agent: unknown, turn: unknown): boolean
  ensure(agent: unknown): void
  prepare?(agent: unknown): Promise<void>
  keepWarm(agents: unknown[]): Promise<void>
}

interface PrivateParts {
  /** The private routes; false when the path is not one of them */
  handleRequest?(req: unknown, res: unknown, pathname: string): Promise<boolean>
  /** Speech for a device key of the private parts; undefined for any other key */
  say?(agentId: string, key: string, text: string): Promise<{ played: boolean }> | { played: boolean } | undefined
  /** Extra device operations for the speaking side */
  deviceOps?(): Record<string, (...args: any[]) => unknown>
  start?(ctx: { terminalSessions: Map<string, unknown> }): Promise<void>
}

declare global {
  // Server parts (server.mjs)
  var _privateParts: PrivateParts | undefined
  var _speakingSides: OptionalSpeakingSides | undefined
  var _callSockets: Map<string, any> | undefined
  var _deviceHost: any
  var _meshNotify: any
  var _originGuard: any
  var _clearMjsHostsCache: (() => void) | undefined
  var _streamSessions: any
  var _speechWorker: any
  var _speechTurn: any
  var _elevenLabsKey: any
  var _voiceEnrollments: any
  // Holds on an agent's new work (lib/agent-holds.ts)
  var _agentHolds: any
  // Agent starts and credentials
  var _agentStarting: Set<string> | undefined
  var _aimCredentialEnvs: any
  var _aimCredentialSeen: any
  var _aimClaudeLogin: any
  var _aimConfirmedStops: any
  var _aimCrashSeen: any
  var _aimDeltaIndexJobs: any
  var _aimDeltaThrottle: any
  // Chat delivery (lib/chat-verify.mjs, server.mjs)
  var __aimPaneLocks: any
  var __deliverChatLine: any
  var __chatQuarantineOutcome: any
  // Team meeting broadcasts
  var __meetingChatBroadcast: any
  var __meetingLoopGuardBroadcast: any
}

export {}
