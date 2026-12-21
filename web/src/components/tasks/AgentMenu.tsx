import { effortLabel } from '@/components/tasks/options'
import NestedMenu, { type NestedRow } from '@/components/tasks/NestedMenu'
import AgentLogo from '@/components/agents/AgentLogo'
import { useState } from 'react'
import ConnectProviderDialog from '@/components/providers/ConnectProviderDialog'
import { effortChoices, useAgentCatalog, type AgentInfo } from '@/hooks/useProviders'
import type { AgentLimits } from '@lunal/shared'
import { cx } from '@/components/ui/cx'

export interface Harness {
  /** The agent key's id. */
  id: string
  /** "Claude Code", plus the key's label when there are several. */
  label: string
  /** The agent's id, for its logo. */
  agent: string
  /** An agent without a key: listed, but can't be picked. */
  disabled?: boolean
  /** The key's account limits, as last reported. */
  limits?: AgentLimits | null
}

/** The tightest of a key's limits, as a hint beside it: "5-hour 92%". Hidden when there's plenty left. */
function LimitHint({ limits }: { limits: AgentLimits }) {
  const tightest = [...limits.windows].sort((a, b) => b.usedPercent - a.usedPercent)[0]
  if (!tightest || (tightest.usedPercent < 50 && !limits.blocked)) return null
  const used = Math.round(tightest.usedPercent)
  return (
    <span
      className={cx('text-[11.5px] tabular-nums', limits.blocked || used >= 95 ? 'text-danger' : used >= 80 ? 'text-warning' : 'text-fg-faint')}
      title={limits.windows.map((window) => `${window.label}: ${Math.round(window.usedPercent)}% used`).join('\n')}
    >
      {tightest.label} {used}%
    </span>
  )
}

/** The model list's note row, before the agent has listed its models. */
const NOTE = '__note__'

/** What runs the task: the harness (agent key), its model and its effort. The chip shows the model and effort. */
export default function AgentMenu({
  agent,
  harnesses,
  harness,
  onHarnessChange,
  harnessLocked = false,
  model,
  onModelChange,
  effort,
  onEffortChange,
  modelsListed = true,
  modelsDiscovering = false,
}: {
  agent: AgentInfo | undefined
  /** Left out where the harness is fixed (an existing task). */
  harnesses?: Harness[]
  harness?: string
  onHarnessChange?: (id: string) => void
  /** The harness shows, grayed out, but can't change (the sandbox is starting, or the agent is working). */
  harnessLocked?: boolean
  /** '' = the agent's first model. */
  model: string
  onModelChange: (model: string) => void
  /** '' = the agent's default effort. */
  effort: string
  onEffortChange: (effort: string) => void
  /** False while the key has no models of its own listed yet (only the agent's few built-in ones): says the rest come later. */
  modelsListed?: boolean
  /** The account's models are being found right now (its agent started in a short-lived sandbox). */
  modelsDiscovering?: boolean
}) {
  const models = agent?.models ?? []
  const currentModel = models.find((m) => m.id === model) ?? models[0]
  const { efforts, defaultEffort } = effortChoices(agent, currentModel?.id ?? '')
  const currentEffort = efforts.includes(effort) ? effort : defaultEffort
  const currentHarness = harnesses?.find((h) => h.id === harness) ?? harnesses?.[0]
  // An agent without a key opens its connect dialog right here.
  const catalog = useAgentCatalog()
  const [connecting, setConnecting] = useState<AgentInfo | null>(null)
  const connected = harnesses?.filter((h) => !h.disabled) ?? []
  const unconnected = harnesses?.filter((h) => h.disabled) ?? []

  const rows: NestedRow[] = [
    ...(harnesses
      ? [
          {
            key: 'harness',
            label: 'Harness',
            value: currentHarness?.label ?? agent?.name,
            valueIcon: <AgentLogo agent={currentHarness?.agent ?? agent?.id} className="size-3.5" />,
            searchable: true,
            choices: [
              ...connected.map((h, index) => ({
                id: h.id,
                label: h.label,
                section: index === 0 ? 'Connected' : undefined,
                icon: <AgentLogo agent={h.agent} name={h.label} />,
                hint: h.limits ? <LimitHint limits={h.limits} /> : undefined,
              })),
              ...unconnected.map((h, index) => ({
                id: h.id,
                label: h.label,
                section: index === 0 ? 'Connect an agent' : undefined,
                icon: <AgentLogo agent={h.agent} name={h.label} className="opacity-60" />,
                hint: <span className="text-[11.5px] text-fg-faint">Add key</span>,
              })),
            ],
            width: 'w-72',
            disabled: harnessLocked,
            selected: currentHarness?.disabled ? undefined : currentHarness?.id,
            onPick: (id: string) => {
              const picked = harnesses.find((h) => h.id === id)
              if (!picked?.disabled) return onHarnessChange?.(id)
              const info = catalog.data?.find((a) => a.id === picked.agent)
              if (info) setConnecting(info)
            },
          },
        ]
      : []),
    {
      key: 'model',
      label: 'Model',
      value: currentModel?.label,
      choices: [
        ...models.map((m) => ({ id: m.id, label: m.label })),
        ...(!modelsListed ? [{ id: NOTE, label: modelsDiscovering ? 'Finding this account’s models…' : 'Models available after its first task', disabled: true }] : []),
      ],
      width: 'w-64',
      selected: currentModel?.id,
      onPick: (id: string) => id !== NOTE && onModelChange(id),
    },
    ...(efforts.length
      ? [
          {
            key: 'effort',
            label: 'Effort',
            value: currentEffort && effortLabel(currentEffort),
            choices: efforts.map((level) => ({
              id: level,
              label: effortLabel(level),
            })),
            selected: currentEffort,
            onPick: onEffortChange,
          },
        ]
      : []),
  ]

  return (
    <>
      <NestedMenu
        title="Agent, model and effort"
        icon={<AgentLogo agent={currentHarness?.agent ?? agent?.id} className="size-3.5 shrink-0" />}
        rows={rows}
        summary={
          <>
            <span className="truncate">{currentModel?.label ?? agent?.name ?? 'Agent'}</span>
            {/* Phones: just the model, so the box's chips fit on one line. */}
            {currentEffort && <span className="hidden text-fg-subtle sm:inline">{effortLabel(currentEffort)}</span>}
          </>
        }
      />
      <ConnectProviderDialog provider={connecting} kind="AGENT" onClose={() => setConnecting(null)} />
    </>
  )
}
