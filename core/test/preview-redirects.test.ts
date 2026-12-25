import { expect, test } from 'vitest'
import { localLocation } from '../src/lib/preview-url.ts'

const page = 'https://box.preview.example/projects/42/edit?tab=files'

test.each([
  ['?saved=1', '/projects/42/edit?saved=1'],
  ['#details', '/projects/42/edit?tab=files#details'],
  ['history', '/projects/42/history'],
  ['../new', '/projects/new'],
  ['/home', '/home'],
])('a preview redirect to %s resolves from the current page', (location, expected) => {
  expect(new URL(localLocation(location, 3000), page).href).toBe(new URL(expected, page).href)
})

test('only redirects back to the previewed server lose their host', () => {
  expect(localLocation('http://localhost:3000/login?next=/docs#form', 3000)).toBe('/login?next=/docs#form')
  expect(localLocation('//127.0.0.1:3000/login', 3000)).toBe('/login')
  expect(localLocation('http://localhost:4000/login', 3000)).toBe('http://localhost:4000/login')
  expect(localLocation('https://example.org/login', 3000)).toBe('https://example.org/login')
})

test('a double slash in the local path stays a path on the preview host', () => {
  const redirect = localLocation('http://localhost:3000//assets/logo?size=2#icon', 3000)
  expect(new URL(redirect, page).href).toBe('https://box.preview.example//assets/logo?size=2#icon')
})

test('a default port follows the protocol of the local redirect', () => {
  expect(localLocation('https://localhost:443/login', 443)).toBe('/login')
  expect(localLocation('https://localhost/login', 80)).toBe('https://localhost/login')
  expect(localLocation('http://[::1]:80/login', 80)).toBe('/login')
  expect(localLocation('ftp://localhost/pub', 80)).toBe('ftp://localhost/pub')
})
