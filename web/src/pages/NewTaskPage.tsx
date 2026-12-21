import { useEffect, useState } from 'react'
import { useRepoBranches } from '@/hooks/useGithub'
import { FaApple, FaLinux, FaWindows } from 'react-icons/fa'
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { IconAdd, IconBranch, IconLayers, IconLock, IconSettings } from '@/icons'
import AgentMenu from '@/components/tasks/AgentMenu'
import ConnectProviderDialog from '@/components/providers/ConnectProviderDialog'
import SandboxLogo from '@/components/providers/SandboxLogo'
import ChipSelect from '@/components/tasks/ChipSelect'
import UsageButton from '@/components/agents/UsageButton'
import NestedMenu from '@/components/tasks/NestedMenu'
import Composer from '@/components/tasks/Composer'
import { useAttachments } from '@/components/tasks/Attachments'
import { useEnvironments } from '@/hooks/useEnvironments'
import { useBackgroundImage, useSettings } from '@/hooks/useSettings'
import { useGithubStatus } from '@/hooks/useGithub'
import {
  useAgentCatalog,
  withKeyModels,
  resolveModel,
  hasListedModels,
  effortChoices,
  machineLabel,
  useCredentialSizes,
  useCredentials,
  useProviderCatalog,
  type ProviderInfo,
} from '@/hooks/useProviders'
import { newTaskId, useCreateTask } from '@/hooks/useTasks'
import { useTabState } from '@/hooks/useTabState'
import { newTaskDraft, saveNewTaskDraft } from '@/lib/newTaskDraft'
import { apiErrorCode, apiErrorMessage } from '@/lib/apiError'
import PlanDialog from '@/components/billing/PlanDialog'
import Dialog from '@/components/ui/Dialog'
import Button from '@/components/ui/Button'
import { buttonClass } from '@/components/ui/classes'
import { useBilling } from '@/hooks/useBilling'
import { toast } from '@/lib/toast'
import AccessChip from '@/components/tasks/AccessChip'
import SizeTag from '@/components/tasks/SizeTag'
import { accessPicker, agentPicker } from '@/lib/commandPickers'
import DotColorPicker from '@/components/ui/DotColorPicker'
import DotField from '@/components/ui/DotField'
import { useBackground } from '@/lib/background'
import { useAccessMode } from '@/lib/accessMode'
import { useHarnesses } from '@/hooks/useHarnesses'
import { useGetMe } from '@/hooks/useMe'

/** `backdrop`: shown behind onboarding, where nothing in it can be used. */
export default function NewTaskPage({ backdrop = false }: { backdrop?: boolean }) {
  const navigate = useNavigate()
  // Back from a task that couldn't be started: its prompt, to try again.
  const returned = useLocation().state as { prompt?: string; planNeeded?: boolean; sandboxBlocked?: string } | null
  const github = useGithubStatus()
  const githubReady = github.data?.configured === true && github.data.connected && !github.data.needsReconnect
  const environments = useEnvironments()
  const credentials = useCredentials()
  const providers = useProviderCatalog()
  const agents = useAgentCatalog()
  const create = useCreateTask()
  const [access, setAccess] = useAccessMode()
  const background = useBackground()
  const { harnesses } = useHarnesses()
  const settings = useSettings()
  const picture = useBackgroundImage(background.style === 'image' ? settings.data?.backgroundImage : null)
  const defaults = settings.data?.defaults
  const [params, setParams] = useSearchParams()
  // Back from Polar's checkout: wait for the payment to land.
  const [checkedOut] = useState(() => params.get('checkout') === 'success')
  const billing = useBilling(checkedOut)
  const needsPlan = billing.data?.enabled === true && !billing.data.licensed
  const [planOpen, setPlanOpen] = useState(() => !!returned?.planNeeded)
  /** Why the sandbox key's account can't run Lunal's sandboxes (Daytona's lower tiers), when a start was stopped for it. */
  const [sandboxBlocked, setSandboxBlocked] = useState(() => returned?.sandboxBlocked ?? null)
  useEffect(() => {
    if (!checkedOut) return
    setParams({}, { replace: true })
  }, [checkedOut, setParams])
  useEffect(() => {
    if (checkedOut && billing.data?.licensed) toast.success('You’re on the Self-host plan', { description: 'Start your first task.' })
  }, [checkedOut, billing.data?.licensed])

  // The unsent message comes back, with the environment it was for.
  const [prompt, setPrompt] = useState(() => returned?.prompt ?? newTaskDraft()?.text ?? '')
  const attachments = useAttachments()
  const [environmentId, setEnvironmentId] = useState(() => newTaskDraft()?.environmentId ?? '')
  // Kept as it's typed (a moment after), until it's sent.
  useEffect(() => {
    const timer = setTimeout(() => saveNewTaskDraft({ text: prompt, environmentId: environmentId || undefined, updatedAt: new Date().toISOString() }), 300)
    return () => clearTimeout(timer)
  }, [prompt, environmentId])
  // The task box's picks last for this browser tab; a new tab starts from the saved defaults (Settings → General).
  const [sandboxKey, setSandboxKey] = useTabState('new-task.sandbox', '')
  // A sandbox provider picked from the menu that has no key yet: its connect dialog.
  const [connectingProvider, setConnectingProvider] = useState<ProviderInfo | null>(null)
  const [agentKey, setAgentKey] = useTabState('new-task.agent', '')
  // Empty until picked: the saved defaults apply.
  const [model, setModel] = useTabState('new-task.model', '')
  const [effort, setEffort] = useTabState('new-task.effort', '')
  const [size, setSize] = useTabState('new-task.size', '')

  const sandboxKeys = (credentials.data ?? []).filter((c) => c.kind === 'SANDBOX' && c.status === 'VALID')
  const agentKeys = (credentials.data ?? []).filter((c) => c.kind === 'AGENT' && c.status === 'VALID')
  const names = new Map([...(providers.data ?? []), ...(agents.data ?? [])].map((c) => [c.id, c.name]))

  const environment = environments.data?.find((e) => e.id === environmentId) ?? environments.data?.[0]
  // The branch the task starts from (its first repo's): the environment's, or its repo's default, unless another is picked.
  const repoBranches = useRepoBranches(environment?.repos[0]?.fullName ?? null)
  const environmentBranch = environment?.repos[0]?.baseBranch ?? repoBranches.data?.defaultBranch ?? ''
  const [branch, setBranch] = useState('')
  /** The sandbox's operating system: only Linux runs today. */
  const [os, setOs] = useState<'linux' | 'macos' | 'windows'>('linux')
  useEffect(() => setBranch(''), [environment?.id])
  const shownBranch = branch || environmentBranch
  // A pick only counts while its key still exists (it may have been removed since).
  const chosenSandboxKey =
    sandboxKeys.find((k) => k.id === sandboxKey)?.id ||
    sandboxKeys.find((k) => k.id === defaults?.sandboxCredentialId)?.id ||
    sandboxKeys[0]?.id ||
    ''
  const chosenAgentKey =
    agentKeys.find((k) => k.id === agentKey)?.id ||
    agentKeys.find((k) => k.id === defaults?.agentCredentialId)?.id ||
    agentKeys[0]?.id ||
    ''
  const chosenKey = agentKeys.find((k) => k.id === chosenAgentKey)
  const agent = withKeyModels(agents.data?.find((a) => a.id === chosenKey?.provider), chosenKey)
  const chosenModel = resolveModel(agent, model || defaults?.model || '')
  const chosenEffort = effort || defaults?.effort || ''
  const provider = providers.data?.find((p) => p.id === sandboxKeys.find((k) => k.id === chosenSandboxKey)?.provider)
  // This key's sizes (locked past its account's limits), or the provider's until they load.
  const keySizes = useCredentialSizes(chosenSandboxKey)
  const { sizes, fixedSize } = keySizes.data ?? provider ?? { sizes: [] }
  const pickable = sizes.filter((s) => !s.unavailable)
  // The pick if it's available here, else the saved default, else the smallest (1 CPU / 4 GB) this key can run.
  const chosenSize = pickable.find((s) => s.id === size)?.id ?? pickable.find((s) => s.id === defaults?.size)?.id ?? pickable[0]?.id ?? ''
  const shownMachine = sizes.find((s) => s.id === chosenSize) ?? fixedSize
  const sizeLabel = shownMachine && machineLabel(shownMachine)

  const loading = github.isLoading || credentials.isLoading || environments.isLoading
  // What a first task needs, in onboarding's order. A server without the GitHub App has nothing to connect there.
  const setup = [
    { label: 'Connect GitHub', done: githubReady || github.data?.configured === false },
    { label: 'Add a coding agent', done: agentKeys.length > 0 },
    { label: 'Add a sandbox provider', done: sandboxKeys.length > 0 },
  ]
  const missing = setup.filter((item) => !item.done)
  // Onboarding not finished, or something it sets up missing since: sending opens it, over this page (the prompt is kept).
  const { data: me } = useGetMe()
  const needsOnboarding = !backdrop && !loading && (!me?.onboardedAt || missing.length > 0 || !environments.data?.length)

  const submit = async () => {
    if (needsOnboarding) {
      saveNewTaskDraft({ text: prompt, environmentId: environmentId || undefined, updatedAt: new Date().toISOString() })
      return navigate('/onboarding')
    }
    if (!environment) return
    if (needsPlan) return setPlanOpen(true)
    const files = await attachments.take()
    const id = newTaskId()
    const text = prompt.trim()
    // Sent: no longer a draft. (If the server refuses, the page comes back with it, and it's kept again.)
    saveNewTaskDraft(null)
    // The task's page opens at once with the prompt and a "Starting" reply; the server catches up behind it.
    const saving = create.mutateAsync({
      id,
      repoFullName: environment.repos[0]?.fullName,
      attachmentInfo: files.info.length ? files.info : undefined,
      environmentId: environment.id,
      // Only when another branch than the environment's was picked.
      branch: branch && branch !== environmentBranch ? branch : undefined,
      prompt: text,
      attachments: files.payload.length ? files.payload : undefined,
      sandboxCredentialId: chosenSandboxKey,
      agentCredentialId: chosenAgentKey,
      // Sent as picked, so a task keeps what it started with.
      model: (agent?.models.some((m) => m.id === chosenModel) ? chosenModel : agent?.models[0]?.id) || undefined,
      effort: (() => {
        const { efforts, defaultEffort } = effortChoices(agent, chosenModel)
        return (efforts.includes(chosenEffort) ? chosenEffort : defaultEffort) || undefined
      })(),
      size: chosenSize || undefined,
      access,
    })
    navigate(`/tasks/${id}`)
    try {
      await saving
    } catch (error) {
      // Back to a new task with the prompt as it was, if the task's page is still the one open. (Attached files aren't kept.)
      const code = apiErrorCode(error)
      const stillOpen = window.location.pathname === `/tasks/${id}`
      // An account that can't run Lunal's sandboxes gets a dialog there, not a toast.
      const blocked = code === 'provider_network_limited' && stillOpen ? apiErrorMessage(error) : undefined
      if (stillOpen) {
        navigate('/tasks/new', { replace: true, state: { prompt: text, planNeeded: code === 'license_required', sandboxBlocked: blocked } })
      }
      if (code !== 'license_required' && !blocked) toast.error("Couldn't start the task", { description: apiErrorMessage(error) })
    }
  }

  const environmentActions = [
    { label: 'New environment', icon: <IconAdd />, onSelect: () => navigate('/environments/new') },
    { label: 'Manage environments', icon: <IconSettings />, onSelect: () => navigate('/environments') },
  ]

  // The sandbox list, in the chip's menu and for /sandbox: your keys, then every other provider to connect.
  const sandboxChoices = [
    ...sandboxKeys.map((k, index) => ({
      id: k.id,
      label: names.get(k.provider) ?? k.provider,
      section: index === 0 ? 'Connected' : undefined,
      icon: <SandboxLogo provider={k.provider} />,
      hint: sandboxKeys.length > 1 ? k.label : undefined,
    })),
    ...(providers.data ?? [])
      .filter((p) => !sandboxKeys.some((k) => k.provider === p.id))
      .map((p, index) => ({
        id: `none:${p.id}`,
        label: p.name,
        section: index === 0 ? 'Connect a provider' : undefined,
        icon: <SandboxLogo provider={p.id} className="opacity-60" />,
        hint: <span className="text-[11.5px] text-fg-faint">Add key</span>,
      })),
  ]
  const pickSandbox = (id: string) => {
    if (!id.startsWith('none:')) return setSandboxKey(id)
    const info = providers.data?.find((p) => `none:${p.id}` === id)
    if (info) setConnectingProvider(info)
  }

  return (
    // Nothing here is text to copy: a double-click on the background selects nothing (the box's own text still can).
    <div className="flex min-h-full flex-col items-center justify-center px-4 py-12 select-none">
      {/* Pinned to the app's main panel (the nearest positioned box), so it fills it whatever the page's height. */}
      {background.style === 'image' && picture.data && (
        <img src={picture.data} alt="" className="pointer-events-none absolute inset-0 z-0 size-full object-cover select-none" />
      )}
      {background.style === 'dots' && (
        <>
          <DotField color={background.color} className="absolute inset-0 z-0 size-full opacity-70 dark:opacity-50" />
          <DotColorPicker color={background.color} className="absolute right-4 bottom-4" />
        </>
      )}
      <ConnectProviderDialog provider={connectingProvider} kind="SANDBOX" onClose={() => setConnectingProvider(null)} />
      <PlanDialog open={planOpen} onClose={() => setPlanOpen(false)} />
      <SandboxBlockedDialog reason={sandboxBlocked} provider={provider} onClose={() => setSandboxBlocked(null)} />
      <div className="relative z-10 w-full max-w-2xl" inert={backdrop} aria-hidden={backdrop || undefined}>
        <h1 className="sr-only">New task</h1>
        {/* No loader: the box shows at once and its menus fill in as the data arrives. It's always
            the box: with setup missing, sending from it opens onboarding. */}
        <>
            {/* Above the box, on the page (not on its tray), at the left: which environment (repos) the task runs in. */}
            <div className="mb-1.5 flex items-center gap-1 px-1">
              {/* Blurred behind it, so it reads over the dots or a picture. */}
              <span className="rounded-lg bg-background/40 backdrop-blur-md">
                <ChipSelect
                  label="Environment"
                  icon={<IconLayers />}
                  value={environment?.id ?? ''}
                  placeholder="Environment"
                  onChange={setEnvironmentId}
                  searchable={(environments.data?.length ?? 0) > 6}
                  menuWidth="w-80"
                  options={(environments.data ?? []).map((e) => {
                    const repos = e.repos.map((repo) => repo.fullName).join(', ')
                    return { value: e.id, label: e.name, hint: e.name === repos ? undefined : repos }
                  })}
                  actions={environmentActions}
                />
              </span>
              {/* The sandbox's OS: Linux for now (every provider runs it); macOS and Windows are listed, not ready yet. */}
              <span className="rounded-lg bg-background/40 backdrop-blur-md">
                <ChipSelect
                  label="Operating system"
                  icon={os === 'linux' ? <FaLinux /> : os === 'macos' ? <FaApple /> : <FaWindows />}
                  value={os}
                  onChange={setOs}
                  menuWidth="w-56"
                  options={[
                    { value: 'linux', label: 'Linux', icon: <FaLinux /> },
                    { value: 'macos', label: 'macOS', hint: 'Soon', disabled: true, icon: <FaApple /> },
                    { value: 'windows', label: 'Windows', hint: 'Soon', disabled: true, icon: <FaWindows /> },
                  ]}
                />
              </span>
            </div>
            <Composer
              value={prompt}
              onChange={setPrompt}
              onSubmit={submit}
              autoFocus={!backdrop}
              minRows={3}
              attachments={attachments}
              placeholder="Describe a change, a bug to fix, or a question about the code…"
              commands={chosenKey?.commands?.length ? chosenKey.commands : agent?.commands}
              modelPicker={{
                agent,
                model: chosenModel,
                effort: chosenEffort,
                modelsListed: hasListedModels(chosenKey, agent),
                modelsDiscovering: !!chosenKey?.modelsDiscovering,
                onSelect: ({ model, effort }) => {
                  if (model !== undefined) setModel(model)
                  if (effort !== undefined) setEffort(effort)
                },
              }}
              pickers={[
                agentPicker(harnesses, chosenAgentKey, setAgentKey),
                {
                  name: 'sandbox',
                  description: 'Choose the sandbox provider',
                  title: 'Sandbox',
                  choices: sandboxChoices,
                  selected: chosenSandboxKey,
                  onPick: pickSandbox,
                },
                accessPicker(access, setAccess),
              ]}
              footer={
                <>
                  <NestedMenu
                    title="Sandbox and machine size"
                    icon={provider && <SandboxLogo provider={provider.id} className="size-3.5 shrink-0" />}
                    summary={
                      <>
                        <span className="truncate">{provider?.name ?? 'Sandbox'}</span>
                        {/* Phones: just the provider, so the box's chips fit on one line. */}
                        {sizeLabel && <span className="hidden text-fg-subtle sm:inline">{sizeLabel}</span>}
                      </>
                    }
                    rows={[
                      {
                        key: 'sandbox',
                        label: 'Sandbox',
                        value: provider?.name,
                        valueIcon: provider && <SandboxLogo provider={provider.id} className="size-3.5" />,
                        width: 'w-64',
                        searchable: true,
                        // Like the agent menu: your keys, then every other provider to connect.
                        choices: sandboxChoices,
                        selected: chosenSandboxKey,
                        onPick: pickSandbox,
                      },
                      ...(sizes.length || fixedSize
                        ? [
                            {
                              key: 'size',
                              label: 'Size',
                              value: sizeLabel,
                              width: sizes.length ? 'w-80' : 'w-[26rem]',
                              hintWhenSelected: true,
                              choices: sizes.length
                                ? sizes.map((s) => ({
                                    id: s.id,
                                    label: machineLabel(s),
                                    icon: <SizeTag size={s.id} />,
                                    disabled: !!s.unavailable,
                                    hint: s.unavailable ? <LockHint reason={s.unavailable} /> : undefined,
                                  }))
                                : // The provider's template fixes the size: that one machine, then every other size, locked.
                                  [
                                    {
                                      id: 'fixed',
                                      label: machineLabel(fixedSize!),
                                      icon: <SizeTag size={ALL_SIZES.find((s) => s.cpus === fixedSize!.cpus && s.memoryGB === fixedSize!.memoryGB)?.id ?? ''} />,
                                    },
                                    ...ALL_SIZES.filter((s) => s.cpus !== fixedSize!.cpus || s.memoryGB !== fixedSize!.memoryGB).map((s) => ({
                                      id: `locked:${s.cpus}-${s.memoryGB}`,
                                      label: machineLabel(s),
                                      icon: <SizeTag size={s.id} />,
                                      disabled: true,
                                      hint: <LockHint reason={`${provider?.name ?? 'It'}: needs a template at this size`} />,
                                    })),
                                  ],
                              selected: sizes.length ? chosenSize : 'fixed',
                              onPick: (id: string) => sizes.length && setSize(id),
                            },
                          ]
                        : []),
                    ]}
                  />
                  <AgentMenu
                    agent={agent}
                    harnesses={harnesses}
                    harness={chosenAgentKey}
                    onHarnessChange={setAgentKey}
                    model={chosenModel}
                    onModelChange={setModel}
                    effort={chosenEffort}
                    onEffortChange={setEffort}
                    modelsListed={hasListedModels(chosenKey, agent)}
                    modelsDiscovering={!!chosenKey?.modelsDiscovering}
                  />
                </>
              }
              tray={
                <>
                  {/* The branch the task starts from (its first repo's): the environment's, unless another is picked. */}
                  {environment?.repos[0] && (
                    <ChipSelect
                      label="Branch"
                      icon={<IconBranch />}
                      mono
                      value={shownBranch}
                      placeholder="Branch"
                      onChange={setBranch}
                      searchable={(repoBranches.data?.branches.length ?? 0) > 8}
                      menuWidth="w-72"
                      options={(repoBranches.data?.branches ?? (shownBranch ? [shownBranch] : [])).map((name) => ({
                        value: name,
                        label: name,
                        hint: name === repoBranches.data?.defaultBranch ? 'default' : undefined,
                      }))}
                    />
                  )}
                  {/* At the right, as in a task: what the agent may do, then each agent account's limits. */}
                  <div className="ml-auto flex shrink-0 items-center gap-1">
                    <AccessChip value={access} onChange={setAccess} />
                    <UsageButton iconOnly above className="relative mr-1.5 flex h-7 items-center" />
                  </div>
                </>
              }
            />
        </>
      </div>
    </div>
  )
}


/** A start stopped before any sandbox was made, because this key's account can't run Lunal's: why, and the way to the provider. */
function SandboxBlockedDialog({ reason, provider, onClose }: { reason: string | null; provider?: ProviderInfo; onClose: () => void }) {
  return (
    <Dialog
      open={!!reason}
      onClose={onClose}
      width="sm"
      title={`${provider?.name ?? 'Your sandbox provider'} can’t run this task`}
      description={reason}
      footer={
        <>
          <Button variant="ghost" size="sm" onClick={onClose}>
            Close
          </Button>
          {provider && (
            <a href={provider.website} target="_blank" rel="noreferrer" onClick={onClose} className={buttonClass({ variant: 'primary', size: 'sm' })}>
              Open {provider.name}
            </a>
          )}
        </>
      }
    />
  )
}

/** Every machine size, as the providers that can pick one offer them (4 GB per CPU). */
const ALL_SIZES = [
  { id: 'xsmall', cpus: 1, memoryGB: 4 },
  { id: 'small', cpus: 2, memoryGB: 8 },
  { id: 'medium', cpus: 4, memoryGB: 16 },
  { id: 'large', cpus: 8, memoryGB: 32 },
  { id: 'xlarge', cpus: 16, memoryGB: 64 },
]

/** Why a size can't be picked, as a lock chip. */
function LockHint({ reason }: { reason: string }) {
  return (
    <span className="flex items-center gap-1 rounded-full border border-border px-1.5 py-px text-[11px] text-fg-muted">
      <IconLock className="size-3" />
      {reason}
    </span>
  )
}
