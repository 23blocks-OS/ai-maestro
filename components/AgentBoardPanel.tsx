'use client'

import { agentTitle } from '@/lib/agent-role-line'
import { useAgentBoard } from '@/hooks/useAgentBoard'
import { useHosts } from '@/hooks/useHosts'
import TaskKanbanBoard from '@/components/team-meeting/TaskKanbanBoard'
import type { Agent } from '@/types/agent'
import { useT } from '@/lib/i18n'
import { serverText } from '@/lib/server-text'

/**
 * The Board tab: what this agent is working on, where each card is, and what it waits for.
 * Shows the agent's own cards plus the cards of its teams that are assigned to it.
 * `hostUrl` is the agent's own host (see getAgentBaseUrl): the board is stored where the agent lives.
 */
export default function AgentBoardPanel({
  agent, agents, hostUrl,
}: {
  agent: Agent
  agents: Agent[]
  hostUrl: string
}) {
  const t = useT()
  const { hosts } = useHosts()
  const { tasks, tasksByStatus, loading, error, createTask, updateTask, deleteTask, addComment, retryComment } = useAgentBoard(agent.id, hostUrl, hosts, [agent.name, agent.alias, agent.label].filter((n): n is string => !!n))
  const name = agentTitle(agent.label || agent.name || agent.id.slice(0, 8), agent.tags)

  return (
    <div className="flex-1 flex flex-col overflow-hidden" data-testid="agent-board">
      {error && (
        <div className="px-4 py-2 text-xs text-amber-300 bg-amber-500/10 border-b border-amber-500/20">
          {t('{error}. The cards below may be out of date.', { error: serverText(error) })}
        </div>
      )}
      {loading && tasks.length === 0 && !error ? (
        <div className="flex-1 flex items-center justify-center text-sm text-gray-500">{t('Loading the board…')}</div>
      ) : (
        <TaskKanbanBoard
          title={t('Board')}
          teamName={name}
          agents={agents}
          tasks={tasks}
          tasksByStatus={tasksByStatus}
          onUpdateTask={updateTask}
          onDeleteTask={deleteTask}
          onCreateTask={createTask}
          onAddComment={addComment}
          onRetryComment={retryComment}
        />
      )}
    </div>
  )
}
