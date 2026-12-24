import type { ReactNode } from 'react'

/** A line with a shorter version for phones: `phone` below 640px, `children` from there up. */
export default function PhoneText({ phone, children }: { phone: ReactNode; children: ReactNode }) {
  return (
    <>
      <span className="max-sm:hidden">{children}</span>
      <span className="sm:hidden">{phone}</span>
    </>
  )
}
