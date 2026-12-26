import { clerkFrontendApiProxy, matchProxyPath } from '@clerk/backend/proxy'
import { CALLBACK_PATH, finishCallback, prepareCallback } from './oauthCallback.ts'

// The app is static files. This only answers /__clerk/*: Clerk's API on the app's own
// domain, so a sign-in that comes back to the wrong browser can be started again there
// (oauthCallback.ts) rather than ending on Clerk's error page.

interface Env {
  ASSETS: { fetch(request: Request): Promise<Response> }
  CLERK_PUBLISHABLE_KEY: string
  /** A Worker secret: `wrangler secret put CLERK_SECRET_KEY`. */
  CLERK_SECRET_KEY?: string
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (!matchProxyPath(request)) return env.ASSETS.fetch(request)

    const isCallback = new URL(request.url).pathname === CALLBACK_PATH
    const { request: incoming, provider } = isCallback ? prepareCallback(request) : { request, provider: null }

    // Clerk's proxy trusts these for its own address. Here they could only come from the visitor.
    const headers = new Headers(incoming.headers)
    headers.delete('x-forwarded-host')
    headers.delete('x-forwarded-proto')

    const response = await clerkFrontendApiProxy(new Request(incoming, { headers }), {
      publishableKey: env.CLERK_PUBLISHABLE_KEY,
      secretKey: env.CLERK_SECRET_KEY,
    })
    return isCallback ? finishCallback(incoming, response, provider) : response
  },
}
