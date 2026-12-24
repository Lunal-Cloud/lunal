import { expect, test } from 'vitest'
import { fromDrive, shimTarget } from '../src/windows.ts'

test('Git Bash’s paths become Windows’, but not its own folders', () => {
  expect(fromDrive('/c/Users/dev/workspace/lunal')).toBe('C:\\Users\\dev\\workspace\\lunal')
  expect(fromDrive('/d')).toBe('D:\\')
  expect(fromDrive('/tmp/lunal')).toBeNull()
  expect(fromDrive('/cat/x')).toBeNull()
})

test('an npm command’s .cmd file gives the program or script it starts', () => {
  const folder = 'C:\\Users\\dev\\.lunal\\node'
  expect(shimTarget('CALL :find_dp0\r\n"%dp0%\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe"   %*\r\n', folder)).toBe(
    `${folder}\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe`,
  )
  const script = [
    'IF EXIST "%dp0%\\node.exe" (',
    '  SET "_prog=%dp0%\\node.exe"',
    ')',
    'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*',
  ].join('\r\n')
  expect(shimTarget(script, folder)).toBe(`${folder}\\node_modules\\@openai\\codex\\bin\\codex.js`)
  expect(shimTarget('@echo off\r\necho hi', folder)).toBeNull()
})
