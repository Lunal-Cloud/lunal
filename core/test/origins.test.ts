import { describe, expect, test } from 'vitest'
import { authorizedPartiesFor, clerkPartiesFor, isAllowedOrigin, isAzpAllowedWithoutOrigin } from '../src/lib/origins.ts'

// WEB_ORIGINS for tests (test/setup.ts): http://localhost:3000,https://*.preview.example.com

describe('isAllowedOrigin', () => {
  test('allows exact origins', () => {
    expect(isAllowedOrigin('http://localhost:3000')).toBe(true)
  })

  test('allows one label under a wildcard', () => {
    expect(isAllowedOrigin('https://abc-123.preview.example.com')).toBe(true)
    expect(isAllowedOrigin('https://ABC.preview.example.com')).toBe(true)
  })

  test.each([
    undefined,
    null,
    '',
    'http://localhost:3001',
    'https://localhost:3000',
    'https://preview.example.com',
    'https://a.b.preview.example.com',
    'http://abc.preview.example.com',
    'https://abc.preview.example.com:8443',
    'https://abc.preview.example.com.evil.com',
    'https://abcpreview.example.com',
    'https://-abc.preview.example.com',
  ])('refuses %j', (origin) => {
    expect(isAllowedOrigin(origin)).toBe(false)
  })
})

describe('authorizedPartiesFor', () => {
  test('passes an allowed origin through as the one party', () => {
    expect(authorizedPartiesFor('https://abc.preview.example.com')).toEqual(['https://abc.preview.example.com'])
  })

  test('falls back to the exact origins', () => {
    expect(authorizedPartiesFor('https://evil.com')).toEqual(['http://localhost:3000'])
    expect(authorizedPartiesFor(undefined)).toEqual(['http://localhost:3000'])
  })
})

describe('native apps (no Origin)', () => {
  test('Clerk checks no party without an Origin, and the usual ones with one', () => {
    expect(clerkPartiesFor(undefined)).toEqual([])
    expect(clerkPartiesFor('https://evil.com')).toEqual(['http://localhost:3000'])
    expect(clerkPartiesFor('https://abc.preview.example.com')).toEqual(['https://abc.preview.example.com'])
  })

  test('accepts a token with no azp, or one minted for an exact origin', () => {
    expect(isAzpAllowedWithoutOrigin(undefined)).toBe(true)
    expect(isAzpAllowedWithoutOrigin('http://localhost:3000')).toBe(true)
  })

  test.each(['https://evil.com', 'https://abc.preview.example.com', '', 42])('refuses azp %j', (azp) => {
    expect(isAzpAllowedWithoutOrigin(azp)).toBe(false)
  })
})
