import { lazy, Suspense, useState } from 'react'
import { useIsFetching, useQueryClient } from '@tanstack/react-query'
import { IconBranch, IconFolder, IconPanelRightClose, IconReload, IconSearch, IconTerminal } from '@/icons'
import PanelNote from '@/components/tasks/PanelNote'
import { FileTree } from '@/components/tasks/FileEditor'
import SearchPanel from '@/components/tasks/SearchPanel'
import { IconButton } from '@/components/ui/Button'
import Segmented from '@/components/ui/Segmented'
import { Loading } from '@/components/ui/Spinner'
import type { OpenOptions } from '@/hooks/useEditorTabs'
import type { SavedTerminals, SidebarTab } from '@/lib/taskLayout'
import { taskFilesKey, taskGitKey, type Task } from '@/hooks/useTasks'

const REFRESH_LABEL: Record<SidebarTab, string> = {
  files: 'Refresh files',
  search: 'Refresh search results',
  changes: 'Refresh changes',
  terminal: 'Reconnect terminals',
}

// xterm.js only loads once someone opens a terminal.
const TerminalPanel = lazy(() => import('@/components/tasks/TerminalPanel'))


/**
 * The task's right sidebar: the file tree, the changed files, and terminals.
 * Everything stays mounted while you switch tabs (or hide the sidebar), so
 * open folders stay open and shells keep running.
 */
export default function TaskSidebar({
  task,
  visible,
  tab,
  onTabChange,
  selectedFile,
  onOpenFile,
  onFilesRemoved,
  searchNonce,
  terminalStarted,
  terminals,
  onTerminalsChange,
  terminalQuiet,
  onTerminalKill,
  onClose,
}: {
  task: Task
  /** The sidebar is on screen. */
  visible: boolean
  tab: SidebarTab
  onTabChange: (tab: SidebarTab) => void
  selectedFile: string | null
  onOpenFile: (path: string, options?: OpenOptions) => void
  /** Files deleted or renamed in the explorer. */
  onFilesRemoved: (paths: string[], renamedTo?: string) => void
  /** Changes when ⌘⇧F asks for the search box. */
  searchNonce: number
  terminalStarted: boolean
  /** The task's terminal tabs, as last left. */
  terminals: SavedTerminals | null
  onTerminalsChange: (terminals: SavedTerminals) => void
  /** The terminals opened with the page, not by a click: they don't take the keyboard. */
  terminalQuiet: boolean
  /** Every terminal was closed. */
  onTerminalKill: () => void
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  /** Bumped to reconnect the terminals (their shells keep running). */
  const [terminalKey, setTerminalKey] = useState(0)
  const fetching =
    useIsFetching({
      queryKey: tab === 'changes' ? taskGitKey(task.id) : [...taskFilesKey(task.id), tab === 'search' ? 'search' : 'dir'],
    }) > 0 && tab !== 'terminal'
  /** Reloads what the open tab shows. */
  const refresh = () => {
    if (tab === 'terminal') return setTerminalKey((key) => key + 1)
    if (tab === 'search') return void queryClient.invalidateQueries({ queryKey: [...taskFilesKey(task.id), 'search'] })
    void queryClient.invalidateQueries({ queryKey: [...taskFilesKey(task.id), 'dir'] })
    if (tab === 'changes') void queryClient.invalidateQueries({ queryKey: taskGitKey(task.id) })
  }
  return (
    <div className="flex h-full flex-col bg-background">
      <div className="flex h-12 shrink-0 items-center gap-1 border-b border-border pr-2 pl-3">
        <Segmented<SidebarTab>
          label="Sidebar"
          role="tablist"
          size="sm"
          variant="plain"
          value={tab}
          onChange={onTabChange}
          options={[
            { value: 'files', label: 'Files', icon: <IconFolder />, iconOnly: true },
            { value: 'search', label: 'Search', icon: <IconSearch />, iconOnly: true },
            {
              value: 'changes',
              label: 'Changes',
              icon: <IconBranch />,
              iconOnly: true,
            },
            { value: 'terminal', label: 'Terminal', icon: <IconTerminal />, iconOnly: true },
          ]}
        />
        <span className="flex-1" />
        <IconButton label={REFRESH_LABEL[tab]} onClick={refresh} disabled={tab === 'terminal' && !task.sandbox}>
          <IconReload className={fetching ? 'animate-spin' : undefined} />
        </IconButton>
        {/* The header's toggle closes it on wide screens; here the sidebar covers the header. */}
        <IconButton label="Close sidebar (terminals keep running)" onClick={onClose} className="lg:hidden">
          <IconPanelRightClose />
        </IconButton>
      </div>

      {(['files', 'changes'] as const).map((mode) => (
        <div key={mode} className={`min-h-0 flex-1 overflow-auto ${tab === mode ? '' : 'hidden'}`}>
          <FileTree
            task={task}
            mode={mode === 'files' ? 'all' : 'changes'}
            selected={selectedFile}
            onOpen={onOpenFile}
            onRemoved={onFilesRemoved}
          />
        </div>
      ))}

      <div className={`min-h-0 flex-1 ${tab === 'search' ? '' : 'hidden'}`}>
        <SearchPanel task={task} focusNonce={searchNonce} onOpen={onOpenFile} />
      </div>

      {tab === 'terminal' && !task.sandbox && (
        <div className="min-h-0 flex-1">
          <PanelNote icon={<IconTerminal />} title="No sandbox yet" hint="A terminal opens once the task's sandbox starts" />
        </div>
      )}
      {terminalStarted && !!task.sandbox && (
        <div className={`min-h-0 flex-1 ${tab === 'terminal' ? '' : 'hidden'}`}>
          <Suspense fallback={<Loading className="h-full" />}>
            <TerminalPanel
              key={terminalKey}
              taskId={task.id}
              visible={visible && tab === 'terminal'}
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
