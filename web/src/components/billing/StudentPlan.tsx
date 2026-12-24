import { isClerkAPIResponseError, isReverificationCancelledError } from '@clerk/react/errors'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useLocation } from 'react-router-dom'
import { cardClass, rowsClass, SettingRow, SettingsSection } from '@/components/settings/SettingsFrame'
import Badge from '@/components/ui/Badge'
import Button from '@/components/ui/Button'
import { fieldClass } from '@/components/ui/classes'
import { cx } from '@/components/ui/cx'
import Field from '@/components/ui/Field'
import Skeleton from '@/components/ui/Skeleton'
import { useSchoolEmail, useStudent, useSubmitDocument, type Student } from '@/hooks/useStudent'
import { apiErrorMessage } from '@/lib/apiError'
import { toast } from '@/lib/toast'

/** "Dec 24, 2026". */
export const shortDate = (date: string) => new Date(date).toLocaleDateString(undefined, { dateStyle: 'medium' })

const MAX_BYTES = 10 * 1024 * 1024

/** Clerk's errors, ours, or a plain one thrown here. */
const messageOf = (error: unknown) =>
  isClerkAPIResponseError(error)
    ? (error.errors[0]?.longMessage ?? error.errors[0]?.message ?? 'Something went wrong.')
    : apiErrorMessage(error, error instanceof Error && !('response' in error) ? error.message : undefined)

const started = () => toast.success('You have Self-host free for a year', { description: 'Start your first task.' })

const TITLE = 'Student?'
const DESCRIPTION = 'Get Self-host free for a year, and renew it while you’re still studying.'

/**
 * Settings → Plan: the Self-host plan free for students, by school email or by a document we check.
 * `skeleton` holds its place while it loads, where it's expected to show.
 */
export default function StudentPlan({ skeleton = false }: { skeleton?: boolean }) {
  const student = useStudent()
  const data = student.data
  const [byDocument, setByDocument] = useState(false)
  const shown = data?.canApply === true
  // Arriving from the plan dialog's "Get it free for a year" scrolls here.
  const { hash } = useLocation()
  useEffect(() => {
    if (shown && hash === '#student') window.document.getElementById('student')?.scrollIntoView({ block: 'center' })
  }, [shown, hash])
  if (skeleton && student.isLoading) return <StudentSkeleton />
  // Bought it, or most of a free year is left: nothing to ask for.
  if (!data?.canApply) return null
  const pending = data.latest?.status === 'PENDING'
  const document = byDocument || !data.emailAllowed

  return (
    <SettingsSection
      id="student"
      title={data.until ? 'Renew your student year' : TITLE}
      description={data.emailAllowed ? DESCRIPTION : 'Send a current student ID or enrollment letter for another free year.'}
    >
      {pending ? (
        <div className={rowsClass}>
          <SettingRow
            title={data.latest!.school}
            description={`Sent ${shortDate(data.latest!.createdAt)}. We check these by hand, and your answer shows up here.`}
          >
            <Badge tone="warning">Being checked</Badge>
          </SettingRow>
        </div>
      ) : (
        <div className={cx(cardClass, 'divide-y divide-border')}>
          <div className="p-4">
            <Refusal latest={data.latest} />
            {document ? <DocumentForm uploadsEnabled={data.uploadsEnabled} /> : <EmailForm />}
          </div>
          {data.emailAllowed && data.uploadsEnabled && (
            <p className="px-4 py-3 text-[13px] leading-5 text-fg-muted">
              {document ? 'Have a school email? ' : 'No school email? '}
              <button
                type="button"
                onClick={() => setByDocument(!document)}
                className="font-medium text-foreground underline-offset-2 hover:underline"
              >
                {document ? 'Use it instead' : 'Upload your student ID'}
              </button>
            </p>
          )}
        </div>
      )}
    </SettingsSection>
  )
}

/** The email form's shape, as tall as the real one, so nothing moves when it lands. */
function StudentSkeleton() {
  return (
    <SettingsSection id="student" title={TITLE} description={DESCRIPTION}>
      <div aria-busy className={cx(cardClass, 'divide-y divide-border')}>
        <div className="p-4">
          <Skeleton widths={[100]} className="h-5 w-20 justify-center px-0.5" />
          <div className="mt-[7px] flex items-center gap-2">
            <div className="flex h-9 min-w-0 flex-1 items-center rounded-lg px-3 shadow-[inset_0_0_0_var(--hairline)_var(--border)]">
              <Skeleton widths={[100]} className="w-36" />
            </div>
            <Skeleton widths={[100]} className="w-24" lineClassName="h-9 rounded-[9px]!" />
          </div>
          <Skeleton widths={[100]} className="mt-[7px] h-[17px] w-44 justify-center px-0.5" />
        </div>
        <div className="px-4 py-3">
          <Skeleton widths={[100]} className="h-5 w-60 justify-center" />
        </div>
      </div>
    </SettingsSection>
  )
}

function Refusal({ latest }: { latest: Student['latest'] }) {
  if (latest?.status !== 'REJECTED' && latest?.status !== 'REVOKED') return null
  return (
    <p className="mb-4 text-[13px] leading-5 text-danger">
      {latest.status === 'REJECTED' ? 'We couldn’t accept your last document' : 'Your student plan was taken back'}
      {latest.reason ? `: ${latest.reason}` : '.'}
    </p>
  )
}

/** The input with its buttons beside it; they go under it on a phone. */
const controlRow = 'flex flex-wrap items-center gap-2'
const inputClass = fieldClass('md', 'h-9 sm:text-[13.5px]')
/** Buttons as tall as the input: 36px, between `sm` and `md`. */
const buttonSize = '[--fs:13.5px] [--h:36px] [--px:14px]'
const controlInput = cx(inputClass, 'min-w-48 flex-1')

function EmailForm() {
  const { send, verify } = useSchoolEmail()
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [sent, setSent] = useState(false)
  const failed = sent ? verify.error : send.error
  const error = failed && !isReverificationCancelledError(failed) ? messageOf(failed) : undefined

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (sent) verify.mutate({ email: email.trim(), code: code.trim() }, { onSuccess: started })
    else send.mutate(email.trim(), { onSuccess: (student) => (student ? started() : setSent(true)) })
  }

  return (
    <form onSubmit={submit}>
      {sent ? (
        <Field label="Code" htmlFor="student-code" hint={`We sent a 6-digit code to ${email.trim()}.`} error={error}>
          <div className={controlRow}>
            <input
              id="student-code"
              key="code"
              autoFocus
              required
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              value={code}
              onChange={(event) => setCode(event.target.value.replace(/\D/g, ''))}
              className={controlInput}
            />
            <Button type="submit" variant="brand" className={buttonSize} loading={verify.isPending}>
              Verify
            </Button>
            <Button
              variant="ghost"
              className={buttonSize}
              disabled={verify.isPending}
              onClick={() => {
                setSent(false)
                setCode('')
                verify.reset()
              }}
            >
              Change email
            </Button>
          </div>
        </Field>
      ) : (
        <Field label="School email" htmlFor="student-email" hint="It’s added to your Lunal account." error={error}>
          <div className={controlRow}>
            <input
              id="student-email"
              key="email"
              type="email"
              required
              autoComplete="email"
              placeholder="you@university.edu"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              className={controlInput}
            />
            <Button type="submit" variant="brand" className={buttonSize} loading={send.isPending}>
              Send code
            </Button>
          </div>
        </Field>
      )}
    </form>
  )
}

function DocumentForm({ uploadsEnabled }: { uploadsEnabled: boolean }) {
  const submitDocument = useSubmitDocument()
  const input = useRef<HTMLInputElement>(null)
  const [school, setSchool] = useState('')
  const [file, setFile] = useState<File | null>(null)
  if (!uploadsEnabled) return <p className="text-[13px] leading-5 text-fg-muted">Uploads aren’t set up on this server.</p>
  const tooBig = file !== null && file.size > MAX_BYTES

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        if (file && !tooBig) submitDocument.mutate({ school: school.trim(), file })
      }}
      className="space-y-3"
    >
      <Field label="School" htmlFor="student-school">
        <input
          id="student-school"
          required
          minLength={2}
          maxLength={200}
          value={school}
          onChange={(event) => setSchool(event.target.value)}
          className={inputClass}
        />
      </Field>
      <Field
        label="Student ID or enrollment letter"
        hint="Your name, the school and a current date must be readable. PNG, JPEG, WebP or PDF, up to 10 MB."
        error={tooBig ? 'That file is over 10 MB.' : submitDocument.error ? messageOf(submitDocument.error) : undefined}
      >
        <div className="flex min-w-0 items-center gap-2">
          <Button className={buttonSize} onClick={() => input.current?.click()}>
            {file ? 'Replace' : 'Choose file'}
          </Button>
          {file && <span className="min-w-0 truncate text-[13px] text-fg-muted">{file.name}</span>}
        </div>
        <input
          ref={input}
          type="file"
          accept="image/png,image/jpeg,image/webp,application/pdf"
          className="hidden"
          onChange={(event) => {
            setFile(event.target.files?.[0] ?? null)
            submitDocument.reset()
            event.target.value = ''
          }}
        />
      </Field>
      <Button type="submit" variant="brand" className={buttonSize} disabled={!file || tooBig} loading={submitDocument.isPending}>
        Send to be checked
      </Button>
    </form>
  )
}
