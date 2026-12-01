/**
 * The `boardCards` mesh feed: what each host holds that can show on an agent's board elsewhere. A page filters it
 * for one agent with the same rules the host's own routes use (GET /api/projects?assignee=, GET /api/tasks/shared),
 * so the page asks its own host once instead of every host every few seconds (F107).
 */
import { isCoOwner } from '@/lib/task-due'
import type { TaskWithDeps } from '@/types/task'

/** An open card with extra owners; `primary` is whose card it already is (its assignee, or the board's agent) */
export type CoOwnedCard = TaskWithDeps & { scope: 'agent' | 'team' | 'project'; primary?: string | null; teamName?: string }

export interface BoardFeed {
  /** Every project card with an assignee */
  projectCards: TaskWithDeps[]
  coOwned: CoOwnedCard[]
}

/** Project cards assigned to the agent */
export function assignedTo(feed: BoardFeed | null | undefined, agentId: string): TaskWithDeps[] {
  return (feed?.projectCards || []).filter(c => c.assigneeAgentId === agentId)
}

/** Cards listing the agent (by id or any of its names) as a co-owner that are not already its own */
export function coOwnedBy(feed: BoardFeed | null | undefined, agentId: string, names: string[] = []): CoOwnedCard[] {
  return (feed?.coOwned || []).filter(c =>
    !(c.scope === 'agent' && c.ownerAgentId === agentId) && c.primary !== agentId && isCoOwner(c.owners || undefined, agentId, ...names))
}
