import { AnimatePresence, motion, useReducedMotion } from 'framer-motion'
import { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { IconType } from 'react-icons'
import { FaGithub, FaReddit, FaStar, FaYoutube } from 'react-icons/fa'
import { FaXTwitter } from 'react-icons/fa6'
import { FcGoogle } from 'react-icons/fc'
import { LuEllipsis, LuSparkles, LuUsers } from 'react-icons/lu'
import { SiYcombinator } from 'react-icons/si'
import { Link, useLocation } from 'react-router-dom'
import GithubConnect from '@/components/onboarding/GithubConnect'
import ConnectorSelect from '@/components/onboarding/ConnectorSelect'
import { Loading } from '@/components/ui/Spinner'
import { cx } from '@/components/ui/cx'
import { IconAdd, IconCheck, IconClose, IconLayers } from '@/icons'
import { useEnvironments } from '@/hooks/useEnvironments'
import Button, { IconButton } from '@/components/ui/Button'
import LunalLogo from '@/components/shared/LunalLogo'
import { useGithubStatus } from '@/hooks/useGithub'
import { useSaveOnboarding, type MeUser } from '@/hooks/useMe'
import { useAgentCatalog, useCredentials, useProviderCatalog } from '@/hooks/useProviders'
import { ONBOARDING_STEPS as STEPS, useOnboardingSteps, type OnboardingStep as StepId } from '@/hooks/useOnboarding'
import { apiErrorMessage } from '@/lib/apiError'
import { toast } from '@/lib/toast'

const EASE = [0.22, 1, 0.36, 1] as const

const REPO = 'lunal-cloud/lunal'
const REPO_URL = `https://github.com/${REPO}`

const SOURCES = ['X (Twitter)', 'YouTube', 'Reddit', 'Hacker News', 'Google search', 'An AI assistant', 'A friend or colleague'] as const
const OTHER = 'Other'

/** Each choice's mark, in its brand's color where it has one. */
const SOURCE_ICONS: Record<string, { Icon: IconType; className?: string }> = {
  'X (Twitter)': { Icon: FaXTwitter },
  YouTube: { Icon: FaYoutube, className: 'text-[#ff0033]' },
  Reddit: { Icon: FaReddit, className: 'text-[#ff4500]' },
  'Hacker News': { Icon: SiYcombinator, className: 'text-[#ff6600]' },
  'Google search': { Icon: FcGoogle },
  'An AI assistant': { Icon: LuSparkles, className: 'text-fg-muted' },
  'A friend or colleague': { Icon: LuUsers, className: 'text-fg-muted' },
  [OTHER]: { Icon: LuEllipsis, className: 'text-fg-muted' },
}

const COPY: Record<StepId, { title: string; subtitle: string }> = {
  heard: { title: 'Where did you hear about Lunal?', subtitle: 'It helps us know what’s working.' },
  github: { title: 'Connect GitHub', subtitle: 'Agents clone your repos and open pull requests. You choose which repos.' },
  agent: { title: 'Add a coding agent', subtitle: 'Your own subscription or API key: Claude Code, Codex and more.' },
  sandbox: { title: 'Choose a sandbox provider', subtitle: 'The machines your agents run in. They bill to your own account.' },
  environment: { title: 'Add an environment', subtitle: 'The repos a task starts from, with their setup script and variables.' },
  star: { title: 'One last thing', subtitle: 'If Lunal looks useful, a star on GitHub helps more people find it.' },
}

/**
 * New accounts go through this before anything else, as a page in the app:
 * where they heard of us, GitHub, a coding agent, a sandbox provider, then an
 * environment. It reopens where it was left (GitHub sends you away and
 * back) until it's finished.
 */
export default function OnboardingScreen({
  me,
  onFinished,
  onClose,
}: {
  me: MeUser
  /** After the last step. */
  onFinished: () => void
  /** The × or a click outside the card. */
  onClose: () => void
}) {
  const location = useLocation()
  const credentials = useCredentials()
  const github = useGithubStatus()
  const agents = useAgentCatalog()
  const providers = useProviderCatalog()
  const save = useSaveOnboarding()

  const steps = useOnboardingSteps(me)
  const loading = steps.loading || agents.isLoading || providers.isLoading
  const done = steps.done

  // Opens on the first step not done yet; from then on, Back and Continue move it.
  const [step, setStep] = useState<StepId | null>(null)
  const current = step ?? (loading ? null : steps.next)
  const index = current ? STEPS.indexOf(current) : 0

  // Where you heard of us: one of the choices (anything else saved before counts as Other).
  const saved = me.heardFrom ?? ''
  const savedIsChoice = (SOURCES as readonly string[]).includes(saved)
  const [choice, setChoice] = useState<string>(saved ? (savedIsChoice ? saved : OTHER) : '')
  const heardFrom = choice

  const go = (to: StepId) => setStep(to)

  const next = async () => {
    if (!current) return
    try {
      if (current === 'heard') {
        if (heardFrom !== me.heardFrom) await save.mutateAsync({ heardFrom })
      } else if (current === 'star') {
        await save.mutateAsync({ complete: true })
        onFinished()
        return
      }
      go(STEPS[index + 1]!)
    } catch (error) {
      toast.error("Couldn't save that", { description: apiErrorMessage(error) })
    }
  }

  const canContinue = current === 'heard' ? !!heardFrom : current ? done[current] || current === 'star' : false
  const copy = current ? COPY[current] : null

  // A press outside the card closes it. A native listener on the backdrop itself, so presses in
  // dialogs and menus the steps open (portaled to the body) never count as outside.
  const titleId = useId()
  const reduceMotion = useReducedMotion()
  const backdropRef = useRef<HTMLDivElement>(null)
  const cardRef = useRef<HTMLDivElement>(null)
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  useEffect(() => {
    const backdrop = backdropRef.current
    if (!backdrop) return
    const onPointerDown = (event: PointerEvent) => {
      if (!cardRef.current?.contains(event.target as Node)) closeRef.current()
    }
    // Escape closes it too, unless a dialog a step opened is on top (that one closes first).
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || document.querySelectorAll('[aria-modal="true"]').length > 1) return
      closeRef.current()
    }
    cardRef.current?.focus()
    backdrop.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKey)
    return () => {
      backdrop.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [])

  // Like the app's dialogs: over the whole page on the light scrim, centered, under any dialog a step opens.
  return createPortal(
    <motion.div
      ref={backdropRef}
      className="fixed inset-0 z-40 overflow-y-auto bg-[var(--scrim)]"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.2, ease: 'easeOut' }}
    >
      <div className="flex min-h-full items-center justify-center p-4">
        <motion.div
          ref={cardRef}
          tabIndex={-1}
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          // Like the task box: the white card in a dark tray, everything on the card.
          className="relative w-full max-w-[560px] rounded-[16px] bg-tray p-1 shadow-popover outline-none"
          initial={reduceMotion ? { opacity: 0 } : { opacity: 0, y: 8, scale: 0.97 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          transition={{ duration: 0.26, ease: EASE }}
        >
          <div className="relative flex flex-col rounded-2xl bg-surface shadow-card">
            {/* Close, alone at the card's top right. */}
            <IconButton label="Close" size="sm" onClick={onClose} className="absolute top-3 right-3 z-10">
              <IconClose />
            </IconButton>
            {/* One height for every step, so the card never changes size; a longer step scrolls inside it. */}
            <div className="h-[min(300px,calc(100dvh-200px))] max-sm:h-[min(400px,calc(100dvh-140px))] overflow-y-auto">
              {!current || !copy ? (
                <Loading className="h-full" />
              ) : (
                <AnimatePresence mode="wait" initial={false}>
                  <motion.div
                    key={current}
                    // Blur-in swap between steps.
                    initial={reduceMotion ? { opacity: 0 } : { opacity: 0, y: 6, filter: 'blur(3px)' }}
                    animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
                    exit={reduceMotion ? { opacity: 0 } : { opacity: 0, y: -4, filter: 'blur(3px)' }}
                    transition={{ duration: 0.2, ease: EASE }}
                    className="px-5 pt-5 pb-5"
                  >
                    <h2 id={titleId} className="pr-8 text-base leading-[22px] font-semibold tracking-[-0.01em]">
                      {copy.title}
                    </h2>
                    <p className="mt-0.5 text-[13px] leading-5 text-fg-muted">{copy.subtitle}</p>

                    <div className="mt-4">
                      {current === 'heard' && <HeardFrom choice={choice} onChoice={setChoice} />}
                      {current === 'github' && <GithubConnect status={github.data} returnTo={location.pathname + location.search} />}
                      {current === 'agent' && (
                        <ConnectorSelect kind="AGENT" catalog={agents.data ?? []} credentials={credentials.data ?? []} />
                      )}
                      {current === 'sandbox' && (
                        <ConnectorSelect kind="SANDBOX" catalog={providers.data ?? []} credentials={credentials.data ?? []} />
                      )}
                      {current === 'environment' && <AddEnvironment />}
                      {current === 'star' && <StarRepo />}
                    </div>
                  </motion.div>
                </AnimatePresence>
              )}
            </div>

            <footer className="relative flex shrink-0 items-center justify-between gap-2 px-5 pb-5">
              {/* Kept on the first step too, hidden, so nothing moves when it appears. */}
              <Button
                variant="secondary"
                size="sm"
                onClick={() => go(STEPS[index - 1]!)}
                className={cx(index === 0 && 'invisible')}
                aria-hidden={index === 0 || undefined}
                tabIndex={index === 0 ? -1 : undefined}
              >
                Back
              </Button>
              {/* Which step this is: a dot each, the current one wider. Centered on the card; on a phone, between
                the buttons, where the wider last button would cover it. */}
              <span
                className="flex items-center gap-1.5 sm:absolute sm:left-1/2 sm:-translate-x-1/2"
                aria-label={`Step ${index + 1} of ${STEPS.length}`}
              >
                {STEPS.map((id, i) => (
                  <motion.span
                    key={id}
                    className={cx('h-1.5 rounded-full', i === index ? 'bg-foreground' : i < index ? 'bg-fg-subtle' : 'bg-wash-strong')}
                    initial={false}
                    animate={{ width: i === index ? 16 : 6 }}
                    transition={{ duration: 0.26, ease: EASE }}
                  />
                ))}
              </span>
              <Button variant="primary" size="sm" onClick={() => void next()} disabled={!canContinue || save.isPending}>
                {current === 'star' ? 'Start using Lunal' : 'Continue'}
              </Button>
            </footer>
          </div>
        </motion.div>
      </div>
    </motion.div>,
    document.body,
  )
}

function HeardFrom({ choice, onChoice }: { choice: string; onChoice: (value: string) => void }) {
  return (
    <div>
      <div role="radiogroup" aria-label="Where did you hear about Lunal?" className="grid gap-2 sm:grid-cols-2">
        {[...SOURCES, OTHER].map((source) => {
          const active = source === choice
          const { Icon, className } = SOURCE_ICONS[source]!
          return (
            <button
              key={source}
              type="button"
              role="radio"
              aria-checked={active}
              onClick={() => onChoice(source)}
              className={cx(
                'flex h-10 items-center gap-2.5 rounded-[9px] px-3.5 text-left text-[13.5px] transition-[box-shadow,background-color] duration-150',
                // The chosen one's ring is its focus mark too: no second ring around it.
                active ? 'bg-wash-strong shadow-card' : 'bg-surface shadow-card hover:shadow-card-hover',
              )}
            >
              <Icon className={cx('size-4 shrink-0', className)} aria-hidden />
              <span className="flex-1">{source}</span>
              {active && <IconCheck className="size-4" />}
            </button>
          )
        })}
      </div>
    </div>
  )
}

/** The environments made so far, and a way to make one (its form, then back here). */
function AddEnvironment() {
  const environments = useEnvironments()
  const list = environments.data ?? []
  return (
    <div className="flex flex-col gap-3">
      {list.length > 0 && (
        <div className="rounded-xl bg-surface shadow-card">
          {list.map((e, i) => (
            <div key={e.id} className={cx('flex items-center gap-3 px-4 py-3', i > 0 && 'border-t border-border')}>
              <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-wash text-fg-muted [&>svg]:size-4">
                <IconLayers />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13.5px] font-medium">{e.name}</span>
                <span className="block truncate text-[12.5px] text-fg-muted">{e.repos.map((r) => r.fullName).join(', ')}</span>
              </span>
              <span className="grid size-5 shrink-0 place-items-center rounded-full bg-success-soft text-success">
                <IconCheck className="size-3" />
              </span>
            </div>
          ))}
        </div>
      )}
      <Link
        to="/environments/new?from=onboarding"
        className="flex h-11 items-center gap-2.5 rounded-xl bg-surface px-4 text-[13.5px] font-medium shadow-card transition-shadow hover:shadow-card-hover"
      >
        <IconAdd className="size-4 text-fg-muted" />
        {list.length ? 'Add another environment' : 'New environment'}
      </Link>
    </div>
  )
}

/** The last step: Lunal's mark with a star on it, the repo, and a simple GitHub link. */
function StarRepo() {
  const [starred, setStarred] = useState(false)
  return (
    <div className="flex flex-col items-center pt-1 text-center">
      <span className="relative grid size-20 place-items-center rounded-2xl bg-surface shadow-card">
        <LunalLogo size={60} />
        <span className="absolute -right-1.5 -bottom-1.5 grid size-6 place-items-center rounded-full bg-surface shadow-card">
          <FaStar className="size-3.5 text-[#e3b341]" />
        </span>
      </span>
      <p className="mt-3 text-[14px] font-medium">{REPO}</p>
      <p className="mt-0.5 text-[12.5px] text-fg-muted">Run your coding agents in the cloud.</p>

      <a
        href={REPO_URL}
        target="_blank"
        rel="noreferrer"
        onClick={() => setStarred(true)}
        className="mt-5 inline-flex h-9 items-center gap-2 rounded-[9px] bg-brand px-4 text-[13px] font-medium text-on-brand shadow-card transition-[filter] hover:brightness-105"
      >
        <FaGithub className="size-4" />
        {starred ? 'Thanks for the star!' : 'Star on GitHub'}
      </a>
    </div>
  )
}
