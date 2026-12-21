import { afterEach, describe, expect, test, vi } from 'vitest'
import { daytonaProvider } from '../src/sandbox/providers/daytona.ts'
import { ProviderError } from '../src/sandbox/types.ts'

afterEach(() => vi.unstubAllGlobals())

/** Daytona's GET /organizations, answering with these organizations (or a status). */
const organizations = (body: unknown, status = 200) => {
  const fetch = vi.fn(async () => Response.json(body, { status }))
  vi.stubGlobal('fetch', fetch)
  return fetch
}

// Each test its own key: the answer is kept for a few minutes per key.
let n = 0
const key = () => ({ apiKey: `dtn_test_${n++}` })

describe('Daytona preflight', () => {
  test('stops a start when the organization limits its sandboxes’ internet', async () => {
    organizations([{ sandboxLimitedNetworkEgress: true }])
    const error = await daytonaProvider.preflight!(key()).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(ProviderError)
    expect((error as ProviderError).kind).toBe('network_limited')
  })

  test('lets it start on full internet, or when one of its organizations has it', async () => {
    organizations([{ sandboxLimitedNetworkEgress: false }])
    await expect(daytonaProvider.preflight!(key())).resolves.toBeUndefined()
    organizations([{ sandboxLimitedNetworkEgress: true }, { sandboxLimitedNetworkEgress: false }])
    await expect(daytonaProvider.preflight!(key())).resolves.toBeUndefined()
  })

  test('says nothing when it can’t tell', async () => {
    organizations({ message: 'nope' }, 500)
    await expect(daytonaProvider.preflight!(key())).resolves.toBeUndefined()
    vi.stubGlobal('fetch', async () => Promise.reject(new Error('offline')))
    await expect(daytonaProvider.preflight!(key())).resolves.toBeUndefined()
  })

  test('asks Daytona once per key for a while', async () => {
    const fetch = organizations([{ sandboxLimitedNetworkEgress: false }])
    const credentials = key()
    await daytonaProvider.preflight!(credentials)
    await daytonaProvider.preflight!(credentials)
    expect(fetch).toHaveBeenCalledTimes(1)
  })
})
