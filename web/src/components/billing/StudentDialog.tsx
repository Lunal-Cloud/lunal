import { useEffect } from 'react'
// Not in the Jiggicons this project has.
import { LuGraduationCap } from 'react-icons/lu'
import { useLocation, useNavigate } from 'react-router-dom'
import Button from '@/components/ui/Button'
import Dialog from '@/components/ui/Dialog'
import { useStudent } from '@/hooks/useStudent'

/** Set on the way in from the website's student page (App.tsx, /students). */
export const FROM_STUDENTS = { student: true }
export const isFromStudents = (state: unknown) => (state as { student?: boolean } | null)?.student === true

/**
 * The website's "Get it free", once signed in: says what's left to do and opens
 * Settings → Plan's student form. Someone with nothing to verify (they have the
 * plan, or their document is being checked) goes straight there to see it.
 */
export default function StudentDialog() {
  const location = useLocation()
  const navigate = useNavigate()
  const open = isFromStudents(location.state)
  const { data } = useStudent(open)
  const nothingToDo = data !== undefined && (!data.canApply || data.latest?.status === 'PENDING')

  useEffect(() => {
    if (open && nothingToDo) navigate('/settings/plan#student', { replace: true })
  }, [open, nothingToDo, navigate])

  // Clears the mark, so it isn't asked again; a new account goes on to onboarding.
  const close = () => navigate(location.pathname, { replace: true })

  return (
    <Dialog
      open={open && data !== undefined && !nothingToDo}
      onClose={close}
      width="sm"
      icon={
        <span className="flex size-10 items-center justify-center rounded-[10px] bg-brand/10 text-brand">
          <LuGraduationCap aria-hidden className="size-5" />
        </span>
      }
      title="Get Self-host free for a year"
      description="One step left: show us you’re a student, with your school email or a student ID."
    >
      {/* Not `footer`: no line above the buttons. */}
      <div className="flex items-center justify-end gap-2">
        <Button variant="ghost" size="sm" onClick={close}>
          Not now
        </Button>
        <Button variant="primary" size="sm" onClick={() => navigate('/settings/plan#student', { replace: true })}>
          Verify I’m a student
        </Button>
      </div>
    </Dialog>
  )
}
