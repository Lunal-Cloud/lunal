import type { AccessMode } from '@lunal/shared'
import AgentLogo from '@/components/agents/AgentLogo'
import type { CommandPicker } from '@/components/tasks/ChoicePicker'
import type { Harness } from '@/components/tasks/AgentMenu'
import { ACCESS_OPTIONS } from '@/lib/accessMode'

/** `/access`: how much the agent may do without asking. */
export const accessPicker = (access: AccessMode, onChange: (access: AccessMode) => void): CommandPicker => ({
  name: 'access',
  description: 'Choose what the agent may do without asking',
  title: 'Access',
  choices: ACCESS_OPTIONS.map((option) => ({ id: option.value, label: option.label, hint: option.hint })),
  selected: access,
  onPick: (id) => onChange(id as AccessMode),
})

/** `/agent`: the connected harnesses (agent keys). Connecting another is in the chip's menu. */
export const agentPicker = (harnesses: Harness[], selected: string | undefined, onPick: (id: string) => void): CommandPicker => ({
  name: 'agent',
  description: 'Choose the agent',
  title: 'Harness',
  choices: harnesses
    .filter((harness) => !harness.disabled)
    .map((harness) => ({ id: harness.id, label: harness.label, icon: <AgentLogo agent={harness.agent} name={harness.label} /> })),
  selected,
  onPick,
})
