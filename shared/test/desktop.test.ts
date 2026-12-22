import { describe, expect, test } from 'vitest'
import { parseCoreMessage } from '../src/daemon-protocol.ts'
import { xdotoolArgs, type DesktopAction } from '../src/desktop.ts'

describe('xdotoolArgs', () => {
  test.each<[DesktopAction, string]>([
    [{ type: 'click', x: 10.4, y: -5 }, 'mousemove 10 0 click 1'],
    [{ type: 'click', x: 1, y: 2, button: 'right', double: true }, 'mousemove 1 2 click --repeat 2 3'],
    [{ type: 'move', x: 1, y: 2 }, 'mousemove 1 2'],
    [{ type: 'drag', x: 1, y: 2, toX: 3, toY: 4 }, 'mousemove 1 2 mousedown 1 mousemove 3 4 mouseup 1'],
    [{ type: 'scroll', x: 1, y: 2, dy: -3 }, 'mousemove 1 2 click --repeat 3 4'],
    [{ type: 'scroll', x: 1, y: 2, dy: 500 }, 'mousemove 1 2 click --repeat 50 5'],
    [{ type: 'key', keys: ' ctrl+a  BackSpace ' }, 'key -- ctrl+a BackSpace'],
  ])('%j', (action, args) => {
    expect(xdotoolArgs(action).join(' ')).toBe(args)
  })

  test('typed text stays one argument, never an option', () => {
    expect(xdotoolArgs({ type: 'type', text: '--help $(id)\nx' })).toEqual(['type', '--delay', '8', '--', '--help $(id)\nx'])
  })
})

test('a welcome from an older core has no desktopStart or previewLinks', () => {
  const welcome = { type: 'welcome', sandboxId: 'box', heartbeatMs: 15_000 }
  expect(parseCoreMessage(JSON.stringify(welcome))).toMatchObject({ desktopStart: false, previewLinks: false })
  expect(parseCoreMessage(JSON.stringify({ ...welcome, desktopStart: true, previewLinks: true }))).toMatchObject({ desktopStart: true, previewLinks: true })
})
