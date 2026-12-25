import { expect, test } from 'vitest'
import { copyKey, copyPath, keyOfFile } from '../src/copies.ts'

test('a copy stays inside its task’s folder', () => {
  expect(copyKey('t1', 'src/app.ts')).toBe('t1/src/app.ts')
  for (const path of ['../x', 'a/../../x', '/etc/passwd', 'a//b', './a', 'a/', '', 'a\0b', 5]) expect(copyKey('t1', path)).toBeNull()
  for (const task of ['..', 'a/b', '', '.', null]) expect(copyKey(task, 'a.ts')).toBeNull()
})

test('a changed file leads back to its copy', () => {
  const key = copyKey('t1', 'src/né w.ts')!
  expect(copyPath('/root', key)).toBe('/root/t1/src/né w.ts')
  expect(keyOfFile('t1/src/né w.ts'.normalize('NFD'))).toBe(key.normalize('NFC'))
})
