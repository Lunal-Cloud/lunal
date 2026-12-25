import { lazy, Suspense, useState, type ComponentProps } from 'react'
import { useIsFetching, useQueryClient } from '@tanstack/react-query'
import { IconBranch, IconPanelRightClose, IconReload, IconTerminal } from '@/icons'
import DiffPanel from '@/components/tasks/DiffPanel'
import OpenInEditor from '@/components/tasks/OpenInEditor'
import PanelNote from '@/components/tasks/PanelNote'
import type WebTaskSidebar from '@/components/tasks/TaskSidebar'
import { IconButton } from '@/components/ui/Button'
import Segmented from '@/components/ui/Segmented'
import { Loading } from '@/components/ui/Spinner'
import { taskFilesKey, taskGitKey } from '@/hooks/useTasks'

// xterm.js only loads once someone opens a terminal.
const TerminalPanel = lazy(() => import('@/components/tasks/TerminalPanel'))

/**
 * The task's right sidebar in the desktop app: what changed, and terminals. No
 * file tree, search or git tools: those are the user's own editor's.
 */
export default function TaskSidebar({
  task,
  visible,
  tab,
  onTabChange,
  terminalStarted,
  terminals,
  onTerminalsChange,
  terminalQuiet,
  onTerminalKill,
  onClose,
}: ComponentProps<typeof WebTaskSidebar>) {
  const queryClient = useQueryClient()
  /** Bumped to reconnect the terminals (their shells keep running). */
  const [terminalKey, setTerminalKey] = useState(0)
  const terminal = tab === 'terminal'
  const fetching = useIsFetching({ queryKey: taskFilesKey(task.id) }) > 0 && !terminal
  const refresh = () => {
    if (terminal) return setTerminalKey((key) => key + 1)
    void queryClient.invalidateQueries({ queryKey: taskFilesKey(task.id) })
    void queryClient.invalidateQueries({ queryKey: taskGitKey(task.id) })
  }

  return (
    <div data-titlebar-cover className="flex h-full flex-col bg-background">
      <div data-titlebar className="@container flex h-12 shrink-0 items-center gap-1 border-b border-border pr-2 pl-3">
        <Segmented<'changes' | 'terminal'>
          label="Sidebar"
          role="tablist"
          size="sm"
          variant="plain"
          value={terminal ? 'terminal' : 'changes'}
          onChange={onTabChange}
          options={[
            { value: 'changes', label: 'Diff', icon: <IconBranch /> },
            { value: 'terminal', label: 'Terminal', icon: <IconTerminal /> },
          ]}
        />
        <span className="flex-1" />
        <OpenInEditor task={task} />
        <IconButton label={terminal ? 'Reconnect terminals' : 'Refresh diff'} onClick={refresh} disabled={terminal && !task.sandbox}>
          <IconReload className={fetching ? 'animate-spin' : undefined} />
        </IconButton>
        {/* The header's toggle closes it on wide screens; here the sidebar covers the header. */}
        <IconButton label="Close sidebar (terminals keep running)" onClick={onClose} className="lg:hidden">
          <IconPanelRightClose />
        </IconButton>
      </div>

      <div className={`min-h-0 flex-1 overflow-y-auto ${terminal ? 'hidden' : ''}`}>
        <DiffPanel task={task} />
      </div>
      {terminal && !task.sandbox && (
        <div className="min-h-0 flex-1">
          <PanelNote icon={<IconTerminal />} title="No sandbox yet" hint="A terminal opens once the task's sandbox starts" />
        </div>
      )}
      {terminalStarted && !!task.sandbox && (
        <div className={`min-h-0 flex-1 ${terminal ? '' : 'hidden'}`}>
          <Suspense fallback={<Loading className="h-full" />}>
            <TerminalPanel
              key={terminalKey}
              taskId={task.id}
              visible={visible && terminal}
              saved={terminals}
              onTabsChange={onTerminalsChange}
              quiet={terminalQuiet && terminalKey === 0}
              onKill={onTerminalKill}
            />
          </Suspense>
        </div>
      )}
    </div>
  )
}
