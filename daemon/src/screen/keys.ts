/*
 * Which Windows keys a browser's key press is. A character is typed with the
 * key that has it on the machine's own keyboard layout, so programs see a real
 * key (shortcuts, games); one that layout doesn't have goes in as the
 * character itself.
 */

/** A key: its virtual-key code, and whether it's one of the "extended" ones (the arrows, the right Ctrl). */
export interface VirtualKey {
  vk: number
  extended?: boolean
}
export type Press = VirtualKey | { character: string }

export const SHIFT = [0xa0, 0xa1]
export const CONTROL = [0xa2, 0xa3]
export const ALT = [0xa4, 0xa5]
const WINDOWS_KEYS = [0x5b, 0x5c]

/** Keys that aren't characters, by the browser's `code`. */
const BY_CODE: Record<string, VirtualKey> = {
  Backspace: { vk: 0x08 },
  Tab: { vk: 0x09 },
  Enter: { vk: 0x0d },
  NumpadEnter: { vk: 0x0d, extended: true },
  Pause: { vk: 0x13 },
  CapsLock: { vk: 0x14 },
  Escape: { vk: 0x1b },
  PageUp: { vk: 0x21, extended: true },
  PageDown: { vk: 0x22, extended: true },
  End: { vk: 0x23, extended: true },
  Home: { vk: 0x24, extended: true },
  ArrowLeft: { vk: 0x25, extended: true },
  ArrowUp: { vk: 0x26, extended: true },
  ArrowRight: { vk: 0x27, extended: true },
  ArrowDown: { vk: 0x28, extended: true },
  PrintScreen: { vk: 0x2c, extended: true },
  Insert: { vk: 0x2d, extended: true },
  Delete: { vk: 0x2e, extended: true },
  MetaLeft: { vk: 0x5b, extended: true },
  MetaRight: { vk: 0x5c, extended: true },
  ContextMenu: { vk: 0x5d, extended: true },
  NumLock: { vk: 0x90, extended: true },
  ScrollLock: { vk: 0x91 },
  ShiftLeft: { vk: 0xa0 },
  ShiftRight: { vk: 0xa1 },
  ControlLeft: { vk: 0xa2 },
  ControlRight: { vk: 0xa3, extended: true },
  AltLeft: { vk: 0xa4 },
  AltRight: { vk: 0xa5, extended: true },
  // The number pad without Num Lock.
  Numpad0: { vk: 0x2d },
  Numpad1: { vk: 0x23 },
  Numpad2: { vk: 0x28 },
  Numpad3: { vk: 0x22 },
  Numpad4: { vk: 0x25 },
  Numpad5: { vk: 0x0c },
  Numpad6: { vk: 0x27 },
  Numpad7: { vk: 0x24 },
  Numpad8: { vk: 0x26 },
  Numpad9: { vk: 0x21 },
  NumpadDecimal: { vk: 0x2e },
}
for (let n = 1; n <= 24; n++) BY_CODE[`F${n}`] = { vk: 0x6f + n }

/**
 * `scan` is Windows' VkKeyScanW: the key with that character in its low byte
 * and the modifiers it takes in the high one (1 is Shift), or -1. `held` are
 * the keys down now. Null for what can't be pressed (a dead key, an input method).
 */
export const pressFor = (
  { code, key, text }: { code: string; key: string; text: boolean },
  held: ReadonlySet<number>,
  scan: (character: string) => number,
): Press | null => {
  if ([...key].length !== 1) return BY_CODE[code] ?? null
  // Made with the browser's own modifiers (AltGr, a Mac's Option): only the character counts.
  if (text) return { character: key }
  const found = key.length === 1 ? scan(key) : -1
  if (found === -1) return { character: key }
  const down = (keys: number[]) => keys.some((vk) => held.has(vk))
  // With Ctrl, Alt or the Windows key it's a shortcut: the key matters, not what it would type.
  if (down(CONTROL) || down(ALT) || down(WINDOWS_KEYS)) return { vk: found & 0xff }
  const shift = down(SHIFT) ? 1 : 0
  // Caps Lock is the browser's: letters come as typed, with Shift or without.
  return ((found >> 8) & 0xff) === shift ? { vk: found & 0xff } : { character: key }
}
