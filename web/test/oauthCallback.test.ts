import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { finishCallback, prepareCallback } from '../worker/oauthCallback'
import { takeRestart } from '../src/lib/interruptedSignIn'

const CALLBACK = 'https://app.lunal.cloud/__clerk/v1/oauth_callback'
const redirect = (location: string, status = 301) => new Response(null, { status, headers: { Location: location } })
const refused = () => redirect(`${CALLBACK}?err_code=authorization_invalid#`)

const run = (url: string, response: Response, init?: RequestInit) => {
  const { request, provider } = prepareCallback(new Request(url, init))
  return { request, response: finishCallback(request, response, provider) }
}
const location = (response: Response) => response.headers.get('location')

describe('a sign-in that came back to another browser', () => {
  it.each([
    ['google', '?state=s&code=c&scope=email%20openid'],
    ['google', '?state=s&code=c&iss=https%3A%2F%2Faccounts.google.com'],
    ['github', '?state=s&code=c'],
    ['unknown', '?state=s&error=access_denied'],
  ])('goes to the sign-in page as %s', (provider, query) => {
    expect(location(run(CALLBACK + query, refused()).response)).toBe(`https://app.lunal.cloud/auth?interrupted=${provider}`)
  })

  it("keeps Apple's name through the POST Clerk turns into a GET", () => {
    const posted = run(CALLBACK, redirect(`${CALLBACK}?code=c&state=s`, 303), { method: 'POST', body: 'code=c&state=s' }).response
    const back = run(location(posted)!, refused())
    expect(back.request.url).toBe(`${CALLBACK}?code=c&state=s`)
    expect(location(back.response)).toBe('https://app.lunal.cloud/auth?interrupted=apple')
  })

  it("replaces Clerk's error page when it's opened directly", () => {
    const { response } = run(`${CALLBACK}?err_code=authorization_invalid`, new Response('{}', { status: 403 }))
    expect(location(response)).toBe('https://app.lunal.cloud/auth?interrupted=unknown')
  })

  it('leaves a sign-in that worked, and other errors, alone', () => {
    const done = redirect('https://app.lunal.cloud/sso-callback', 303)
    expect(run(`${CALLBACK}?code=c&state=s`, done).response).toBe(done)
    const other = redirect(`${CALLBACK}?err_code=something_else`)
    expect(run(`${CALLBACK}?code=c&state=s`, other).response).toBe(other)
  })
})

describe('takeRestart', () => {
  beforeEach(() => {
    const kept = new Map<string, string>()
    vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => kept.set(k, v) })
  })
  afterEach(() => vi.unstubAllGlobals())

  it('restarts once, then leaves it to them for two minutes', () => {
    expect(takeRestart('github', 1_000_000)).toBe('github')
    expect(takeRestart('github', 1_030_000)).toBeNull()
    expect(takeRestart('github', 1_120_000)).toBe('github')
  })

  it('ignores anything but the three providers', () => {
    expect(takeRestart('unknown')).toBeNull()
    expect(takeRestart(null)).toBeNull()
  })

  it("doesn't restart when storage is blocked", () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('blocked')
      },
    })
    expect(takeRestart('google')).toBeNull()
  })
})
