import { Platform, type TextStyle, useColorScheme } from 'react-native'

// The web app's default tokens (web/src/index.css).
const light = {
  background: '#ffffff',
  surface: '#ffffff',
  foreground: '#171717',
  fgMuted: '#737373',
  fgSubtle: '#8f8f8f',
  fgFaint: '#b5b5b5',
  border: '#e6e6e8',
  borderStrong: '#d4d4d8',
  borderFocus: '#b4b4bb',
  sidebar: '#f7f7f8',
  scrim: 'rgba(0, 0, 0, 0.18)',
  wash: 'rgba(0, 0, 0, 0.04)',
  washStrong: 'rgba(0, 0, 0, 0.07)',
  accent: '#4fb0fe',
  brand: '#e14b7d',
  onBrand: '#ffffff',
  danger: '#c4320a',
  dangerSoft: '#fdecea',
}

const dark: typeof light = {
  background: '#111113',
  surface: '#19191b',
  foreground: '#ededed',
  fgMuted: '#a1a1a6',
  fgSubtle: '#8b8b92',
  fgFaint: '#5c5c63',
  border: '#2a2a2e',
  borderStrong: '#3a3a40',
  borderFocus: '#4e4e55',
  sidebar: '#0c0c0d',
  scrim: 'rgba(0, 0, 0, 0.5)',
  wash: 'rgba(255, 255, 255, 0.05)',
  washStrong: 'rgba(255, 255, 255, 0.09)',
  accent: '#4fb0fe',
  brand: '#e14b7d',
  onBrand: '#ffffff',
  danger: '#ff8a7a',
  dangerSoft: 'rgba(255, 107, 95, 0.16)',
}

export type Colors = typeof light

export const useColors = (): Colors => (useColorScheme() === 'dark' ? dark : light)

/** Mono text (code, keys, branches, paths). */
export const monoFont = Platform.select({ ios: 'Menlo', default: 'monospace' })

/** The smallest a row may be: Apple's 44pt, Android's 48dp. */
export const ROW_HEIGHT = Platform.OS === 'android' ? 48 : 44

/**
 * For text inputs on web: no browser focus ring (a box drawn inside the field). The
 * field shows focus itself, or the caret does. React Native's types don't list 'none'.
 */
export const noFocusRing = (Platform.OS === 'web' ? { outlineStyle: 'none' } : {}) as TextStyle
