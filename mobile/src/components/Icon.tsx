import { SymbolView } from 'expo-symbols'
import type { ComponentProps } from 'react'

type Names = ComponentProps<typeof SymbolView>['name']
type SF = Extract<Names, string>
type Material = NonNullable<Extract<Names, object>['android']>

/**
 * An icon: an SF Symbol on iOS, a Material Symbol on Android and the web build
 * (design.md 5.1). Decorative: the control it's in carries the label.
 */
export default function Icon({ ios, md, size = 20, color }: { ios: SF; md: Material; size?: number; color: string }) {
  return <SymbolView name={{ ios, android: md, web: md }} size={size} tintColor={color} />
}
