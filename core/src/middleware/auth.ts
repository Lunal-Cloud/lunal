import { getAuth } from '@clerk/express'
import type { NextFunction, Request, Response } from 'express'
import type { Role, User } from '../generated/prisma/client.js'
import { forbidden, unauthorized } from '../lib/http-error.js'
import { isAzpAllowedWithoutOrigin } from '../lib/origins.js'
import { getOrProvisionUser, refreshLocation } from '../services/user-service.js'

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: User
      sessionId?: string
    }
  }
}

/**
 * Requires a valid Clerk session token (signature, expiry and `azp` are
 * checked by clerkMiddleware, or here for native apps, which send no Origin),
 * then loads the local user and enforces app-level access rules.
 */
export const requireAuth = async (req: Request, _res: Response, next: NextFunction) => {
  const auth = getAuth(req, { acceptsToken: 'session_token' })
  if (!auth.isAuthenticated) throw unauthorized()
  if (!req.headers.origin && !isAzpAllowedWithoutOrigin(auth.sessionClaims.azp)) throw unauthorized()

  const user = await getOrProvisionUser(auth.userId)
  if (!user) throw unauthorized()
  if (user.blocked) throw forbidden('account_blocked', 'This account has been blocked.')
  if (!user.emailVerified) throw forbidden('email_unverified', 'Verify your email to continue.')

  req.user = user
  req.sessionId = auth.sessionId
  // Where they're signing in from, for the admin dashboard (about once a day).
  refreshLocation(user, auth.sessionId)
  next()
}

export const requireRole =
  (...roles: Role[]) =>
  (req: Request, _res: Response, next: NextFunction) => {
    if (!req.user) throw unauthorized()
    if (!roles.includes(req.user.role)) throw forbidden('forbidden', 'Insufficient permissions.')
    next()
  }
