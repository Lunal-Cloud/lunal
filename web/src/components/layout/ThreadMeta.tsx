import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { FaGithub } from 'react-icons/fa'
import { IconBranch, IconCube, IconLayers } from '@/icons'
import { shortAge } from '@/lib/time'
import AgentLogo from '@/components/agents/AgentLogo'
import SandboxLogo, { hasSandboxLogo } from '@/components/providers/SandboxLogo'
import { cx } from '@/components/ui/cx'
import { useEnvironments } from '@/hooks/useEnvironments'
import { useAgentCatalog, useCredentials, useProviderCatalog } from '@/hooks/useProviders'
import type { TaskSummary } from '@/hooks/useTasks'

/*
 * What a thread runs on and with, shown the same way in the sidebar and in
 * search: its environment (or repo) on the left, its sandbox provider's logo
 * and its agents' logos at the right.
 */

/** What a thread runs on and with, by name: for its row's logos and tooltip. */
export function useThreadMeta(task: TaskSummary) {
  const credentials = useCredentials()
  const agents = useAgentCatalog()
  const providers = useProviderCatalog()
  const environments = useEnvironments()
  const agentKey = credentials.data?.find((c) => c.id === task.agentCredentialId)
  const sandboxKey = credentials.data?.find((c) => c.id === task.sandboxCredentialId)
  const agent = agents.data?.find((a) => a.id === agentKey?.provider)
  const provider = providers.data?.find((p) => p.id === sandboxKey?.provider)
  const environment = environments.data?.find((e) => e.id === task.environmentId)
  const models = agentKey?.models?.length ? agentKey.models : agent?.models
  const model = task.model ? (models?.find((m) => m.id === task.model)?.label ?? task.model) : undefined
  const agentName = agent?.name ?? agentKey?.provider
  // Every agent its chats use, each agent once (two keys of one agent show one logo).
  const agentIds = [
    ...new Set(
      (task.agentCredentialIds ?? [task.agentCredentialId]).flatMap((id) => credentials.data?.find((c) => c.id === id)?.provider ?? []),
    ),
  ]
  const agentList = agentIds.map((id) => ({ id, name: agents.data?.find((a) => a.id === id)?.name ?? id }))
  const sandboxName = provider?.name ?? sandboxKey?.provider
  const tooltip = [
    task.title,
    environment ? `Environment: ${environment.name}` : task.repoFullName && `Repo: ${task.repoFullName}`,
    agentList.length > 1 ? `Agents: ${agentList.map((a) => a.name).join(', ')}` : agentName && `Agent: ${[agentName, model].filter(Boolean).join(' · ')}`,
    sandboxName && `Sandbox: ${sandboxName}`,
  ]
    .filter(Boolean)
    .join('\n')
  return {
    agentId: agentKey?.provider,
    agentName,
    agents: agentList,
    sandboxId: sandboxKey?.provider,
    sandboxName,
    // Above the title: its environment, else its repo.
    place: environment?.name ?? (task.repoFullName || undefined),
    placeIsEnvironment: !!environment,
    model,
    tooltip,
  }
}

export type ThreadMeta = ReturnType<typeof useThreadMeta>

/** Its sandbox provider's logo, then its agents'. `ringColor` is what the agent tiles sit on (they overlap with a ring of it). */
export function ThreadLogos({ meta, className, ringColor = 'var(--sidebar)' }: { meta: ThreadMeta; className?: string; ringColor?: string }) {
  if (!meta.sandboxName && !meta.agents.length) return null
  return (
    <span style={{ '--ring-bg': ringColor } as CSSProperties} className={cx('flex shrink-0 items-center gap-2.5', className)}>
      {meta.sandboxName && (
        <span className="flex" title={meta.sandboxName}>
          {meta.sandboxId && hasSandboxLogo(meta.sandboxId) ? (
            <SandboxLogo provider={meta.sandboxId} className="size-3.5" />
          ) : (
            <IconCube className="size-3.5 text-fg-faint" />
          )}
        </span>
      )}
      {/* Its agents: overlapping round tiles when there are several. */}
      {meta.agents.length > 0 && (
        <span className="flex items-center" title={meta.agents.map((a) => a.name).join(', ')}>
          {meta.agents.length === 1 ? (
            <AgentLogo agent={meta.agents[0]!.id} name={meta.agents[0]!.name} className="size-3.5" />
          ) : (
            meta.agents.map((agent, index) => (
              <span
                key={agent.id}
                style={{ zIndex: meta.agents.length - index }}
                className={cx(
                  'relative grid size-[18px] shrink-0 place-items-center rounded-full bg-surface shadow-[0_0_0_1.5px_var(--ring-bg)]',
                  index > 0 && '-ml-1.5',
                )}
              >
                <AgentLogo agent={agent.id} name={agent.name} className="size-3" />
              </span>
            ))
          )}
        </span>
      )}
    </span>
  )
}

/** The line under a thread's title: where it runs, then its logos. */
export function ThreadMetaLine({ meta, className, ringColor = 'var(--sidebar)' }: { meta: ThreadMeta; className?: string; ringColor?: string }) {
  if (!meta.place && !meta.sandboxName && !meta.agents.length) return null
  return (
    <span className={cx('flex h-4 min-w-0 items-center gap-2', className)}>
      {meta.place && (
        <span className="flex min-w-0 flex-1 items-center gap-1.5 text-[12.5px] leading-none font-normal text-fg-subtle">
          {meta.placeIsEnvironment ? <IconLayers className="size-3.5 shrink-0" /> : <FaGithub className="size-3.5 shrink-0" />}
          <span className="truncate pb-px">{meta.place}</span>
        </span>
      )}
      <ThreadLogos meta={meta} ringColor={ringColor} className="ml-auto" />
    </span>
  )
}

/**
 * A thread's details, beside its row while it's hovered: the title, then where
 * it runs (environment or repo), its sandbox, work branch and folder, and its
 * agents with the model. In the app's popover look.
 */
export function ThreadHoverCard({ task, meta, anchor }: { task: TaskSummary; meta: ThreadMeta; anchor: DOMRect }) {
  const ref = useRef<HTMLDivElement>(null)
  const [top, setTop] = useState(anchor.top)
  // Level with the row, kept on screen.
  useLayoutEffect(() => {
    const height = ref.current?.offsetHeight ?? 0
    setTop(Math.max(8, Math.min(anchor.top - 6, window.innerHeight - height - 8)))
  }, [anchor])
  const line = (key: string, icon: ReactNode, text: ReactNode, mono = false) => (
    <div key={key} className="flex min-w-0 items-center gap-2.5">
      <span className="flex size-4 shrink-0 items-center justify-center text-fg-subtle">{icon}</span>
      <span className={cx('min-w-0 truncate', mono && 'font-mono text-[12px]')}>{text}</span>
    </div>
  )
  // Only what tells threads apart: where it runs, its branch, and what it runs on and with. A model only when one was picked.
  const model = meta.model && !/^default\b/i.test(meta.model) ? meta.model.replace(/\s*\(recommended\)$/i, '') : undefined
  const lines = [
    meta.place && line('place', meta.placeIsEnvironment ? <IconLayers className="size-3.5" /> : <FaGithub className="size-3.5" />, meta.place),
    task.branch && line('branch', <IconBranch className="size-3.5" />, task.branch, true),
    meta.sandboxName &&
      line(
        'sandbox',
        meta.sandboxId && hasSandboxLogo(meta.sandboxId) ? <SandboxLogo provider={meta.sandboxId} className="size-3.5" /> : <IconCube className="size-3.5" />,
        meta.sandboxName,
      ),
    ...meta.agents.map((agent, index) =>
      line(`agent:${agent.id}`, <AgentLogo agent={agent.id} name={agent.name} className="size-3.5" />, index === 0 && model ? `${agent.name} · ${model}` : agent.name),
    ),
  ].filter(Boolean)
  return createPortal(
    <div
      ref={ref}
      role="tooltip"
      style={{ top, left: anchor.right + 8 }}
      className="pointer-events-none fixed z-[70] w-max min-w-56 max-w-72 rounded-[12px] bg-surface p-3 text-[13px] text-fg-muted shadow-popover"
    >
      <p className="line-clamp-2 text-[13.5px] leading-5 font-medium text-foreground">{task.title}</p>
      <p className="mt-0.5 text-[12px] text-fg-faint">
        {task.status === 'RUNNING' ? 'Working now' : task.status === 'FAILED' ? 'Last run failed' : `Updated ${shortAge(task.updatedAt)} ago`}
      </p>
      {lines.length > 0 && <div className="mt-2.5 flex flex-col gap-1.5 border-t border-border pt-2.5">{lines}</div>}
    </div>,
    document.body,
  )
}
