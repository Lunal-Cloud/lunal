import * as Haptics from 'expo-haptics'
import { Alert, Platform } from 'react-native'

// Haptics say what happened, quietly (design.md 5.1). None on the web build.
const native = Platform.OS === 'ios' || Platform.OS === 'android'
export const haptics = {
  press: () => native && void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light),
  select: () => native && void Haptics.selectionAsync(),
  success: () => native && void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success),
  error: () => native && void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error),
}

/** Tells something that went wrong: the native alert (the browser's on the web build, which has no Alert). */
export const notify = (title: string, message?: string) => {
  if (Platform.OS === 'web') window.alert(message ? `${title}\n\n${message}` : title)
  else Alert.alert(title, message)
}

/** A destructive confirm: the native alert with the action named for what it does (design.md 5.1). */
export const confirmDestructive = (title: string, message: string, action: string): Promise<boolean> => {
  if (Platform.OS === 'web') return Promise.resolve(window.confirm(`${title}\n\n${message}`))
  return new Promise((resolve) =>
    Alert.alert(title, message, [
      { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
      { text: action, style: 'destructive', onPress: () => resolve(true) },
    ], { cancelable: true, onDismiss: () => resolve(false) }),
  )
}
