import { ALT, CONTROL, pressFor, type Press, type VirtualKey } from './keys.ts'
import type { Input } from './protocol.ts'

/*
 * The mouse, keyboard, cursor and clipboard of the Windows desktop this runs
 * on, through user32. It must run in the session someone is signed in to:
 * a program outside it has no desktop (see WINDOWS_SCREEN in core).
 */

/** What the screen server needs of a machine besides its picture. */
export interface Controls {
  mouse(input: Extract<Input, { type: 'mouse' }>): void
  key(input: Extract<Input, { type: 'key' }>): void
  paste(text: string): void
  /** Lets go of every key and button still down: whoever held them left. */
  release(): void
  /** The cursor's CSS name now. */
  cursor(): string
  /** The clipboard's text if something in the sandbox changed it since the last call. */
  copied(): string | null
}

const INPUT_BYTES = 40
const MOVE = 0x0001
const ABSOLUTE = 0x8000
const VERTICAL_WHEEL = 0x0800
const SIDEWAYS_WHEEL = 0x1000
/** The browser's button bits, and Windows' flags to press and let go. */
const BUTTONS = [
  { bit: 1, down: 0x0002, up: 0x0004 },
  { bit: 2, down: 0x0008, up: 0x0010 },
  { bit: 4, down: 0x0020, up: 0x0040 },
]
const EXTENDED = 0x0001
const KEY_UP = 0x0002
const UNICODE = 0x0004
const UNICODE_TEXT = 13
const MOVEABLE = 0x0002
const MAX_COPIED_BYTES = 2 * 1024 * 1024

/** Windows' own cursors, by resource number. */
const CURSORS: [number, string][] = [
  [32512, 'default'],
  [32513, 'text'],
  [32514, 'wait'],
  [32515, 'crosshair'],
  [32642, 'nwse-resize'],
  [32643, 'nesw-resize'],
  [32644, 'ew-resize'],
  [32645, 'ns-resize'],
  [32646, 'move'],
  [32648, 'not-allowed'],
  [32649, 'pointer'],
  [32650, 'progress'],
]

export const windowsControls = async (): Promise<Controls> => {
  const { dlopen, toArrayBuffer } = await import('bun:ffi')
  const { symbols: user } = dlopen('user32.dll', {
    SendInput: { args: ['u32', 'ptr', 'i32'], returns: 'u32' },
    VkKeyScanW: { args: ['u16'], returns: 'i16' },
    MapVirtualKeyW: { args: ['u32', 'u32'], returns: 'u32' },
    GetCursorInfo: { args: ['ptr'], returns: 'i32' },
    LoadCursorW: { args: ['u64', 'u64'], returns: 'u64' },
    GetClipboardSequenceNumber: { args: [], returns: 'u32' },
    OpenClipboard: { args: ['u64'], returns: 'i32' },
    CloseClipboard: { args: [], returns: 'i32' },
    EmptyClipboard: { args: [], returns: 'i32' },
    GetClipboardData: { args: ['u32'], returns: 'u64' },
    SetClipboardData: { args: ['u32', 'u64'], returns: 'u64' },
  })
  const { symbols: kernel } = dlopen('kernel32.dll', {
    GlobalAlloc: { args: ['u32', 'u64'], returns: 'u64' },
    GlobalLock: { args: ['u64'], returns: 'ptr' },
    GlobalUnlock: { args: ['u64'], returns: 'i32' },
    GlobalSize: { args: ['u64'], returns: 'u64' },
  })

  const send = (inputs: Buffer[]) => {
    if (inputs.length) user.SendInput(inputs.length, Buffer.concat(inputs), INPUT_BYTES)
  }

  const mouseInput = (flags: number, x = 0, y = 0, data = 0) => {
    const input = Buffer.alloc(INPUT_BYTES)
    input.writeInt32LE(x, 8)
    input.writeInt32LE(y, 12)
    input.writeInt32LE(data, 16)
    input.writeUInt32LE(flags, 20)
    return input
  }
  const keyInput = (vk: number, scan: number, flags: number) => {
    const input = Buffer.alloc(INPUT_BYTES)
    input.writeUInt32LE(1, 0)
    input.writeUInt16LE(vk, 8)
    input.writeUInt16LE(scan, 10)
    input.writeUInt32LE(flags, 12)
    return input
  }
  const press = ({ vk, extended }: VirtualKey, down: boolean) =>
    keyInput(vk, user.MapVirtualKeyW(vk, 0), (extended ? EXTENDED : 0) | (down ? 0 : KEY_UP))
  /** Typed as it is: a character past the first 65536 is two. */
  const type = (character: string) =>
    Array.from({ length: character.length }, (_, at) => character.charCodeAt(at)).flatMap((unit) => [
      keyInput(0, unit, UNICODE),
      keyInput(0, unit, UNICODE | KEY_UP),
    ])

  let buttons = 0
  /** Keys down, by the browser's code: what was pressed for each is what's let go. */
  const down = new Map<string, Press>()
  const held = () => new Set([...down.values()].flatMap((pressed) => ('vk' in pressed ? [pressed.vk] : [])))

  const cursors = new Map(CURSORS.map(([id, name]) => [user.LoadCursorW(0, id), name]))
  const cursorInfo = Buffer.alloc(24)
  cursorInfo.writeUInt32LE(cursorInfo.length, 0)

  let clipboardSeen = user.GetClipboardSequenceNumber()
  const withClipboard = <T>(fn: () => T): T | null => {
    // Another program can have it open for a moment.
    for (let tries = 0; tries < 5; tries++) {
      if (user.OpenClipboard(0)) {
        try {
          return fn()
        } finally {
          user.CloseClipboard()
        }
      }
      Bun.sleepSync(5)
    }
    return null
  }

  return {
    mouse(input) {
      const inputs = [mouseInput(MOVE | ABSOLUTE, input.x, input.y)]
      for (const { bit, down: pressed, up } of BUTTONS) {
        if ((input.buttons ^ buttons) & bit) inputs.push(mouseInput(input.buttons & bit ? pressed : up))
      }
      buttons = input.buttons
      if (input.wheelY) inputs.push(mouseInput(VERTICAL_WHEEL, 0, 0, input.wheelY))
      if (input.wheelX) inputs.push(mouseInput(SIDEWAYS_WHEEL, 0, 0, input.wheelX))
      send(inputs)
    },
    key(input) {
      if (!input.down) {
        const pressed = down.get(input.code)
        down.delete(input.code)
        if (pressed && 'vk' in pressed) send([press(pressed, false)])
        return
      }
      const pressed = pressFor(input, held(), (character) => user.VkKeyScanW(character.charCodeAt(0)))
      if (!pressed) return
      if ('vk' in pressed) {
        down.set(input.code, pressed)
        return send([press(pressed, true)])
      }
      // A character with Ctrl or Alt down would be a shortcut: they're up while it's typed.
      const modifiers = input.text
        ? [...down.values()].filter((key): key is VirtualKey => 'vk' in key && [...CONTROL, ...ALT].includes(key.vk))
        : []
      send([...modifiers.map((key) => press(key, false)), ...type(pressed.character), ...modifiers.map((key) => press(key, true))])
    },
    paste(text) {
      const bytes = Buffer.from(`${text.replace(/\r?\n/g, '\r\n')}\0`, 'utf16le')
      withClipboard(() => {
        user.EmptyClipboard()
        const memory = kernel.GlobalAlloc(MOVEABLE, bytes.length)
        const at = memory && kernel.GlobalLock(memory)
        if (!at) return
        new Uint8Array(toArrayBuffer(at, 0, bytes.length)).set(bytes)
        kernel.GlobalUnlock(memory)
        // Windows owns the memory from here on.
        user.SetClipboardData(UNICODE_TEXT, memory)
      })
      clipboardSeen = user.GetClipboardSequenceNumber()
    },
    release() {
      send([
        ...[...down.values()].flatMap((key) => ('vk' in key ? [press(key, false)] : [])),
        ...BUTTONS.flatMap(({ bit, up }) => (buttons & bit ? [mouseInput(up)] : [])),
      ])
      down.clear()
      buttons = 0
    },
    cursor() {
      if (!user.GetCursorInfo(cursorInfo)) return 'default'
      if (!(cursorInfo.readUInt32LE(4) & 1)) return 'none'
      return cursors.get(cursorInfo.readBigUInt64LE(8)) ?? 'default'
    },
    copied() {
      const now = user.GetClipboardSequenceNumber()
      if (now === clipboardSeen) return null
      const text = withClipboard(() => {
        const memory = user.GetClipboardData(UNICODE_TEXT)
        if (!memory) return ''
        const size = Number(kernel.GlobalSize(memory))
        const at = size && size <= MAX_COPIED_BYTES && kernel.GlobalLock(memory)
        if (!at) return ''
        const copy = Buffer.from(new Uint8Array(toArrayBuffer(at, 0, size)))
        kernel.GlobalUnlock(memory)
        return copy.toString('utf16le').split('\0')[0]!.replaceAll('\r\n', '\n')
      })
      // Null: another program had it open. Asked again next time.
      if (text === null) return null
      clipboardSeen = now
      return text || null
    },
  }
}
