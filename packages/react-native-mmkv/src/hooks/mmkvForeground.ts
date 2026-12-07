import { AppState } from 'react-native'
import type { NativeEventSubscription } from 'react-native'

export interface MMKVForegroundSubscription {
  remove: () => void
}

/**
 * Notifies when the app returns to the foreground.
 *
 * MMKV instances can be changed by the App Group container, app extensions or
 * background services while the app is in the background. The native
 * `checkContentChanged()` call reloads the file, but the value-changed
 * listeners are only fired for writes made through this process, so the hooks
 * need an explicit refresh on the way back to the active state.
 */
export function registerMMKVForegroundListener(
  onForeground: () => void
): MMKVForegroundSubscription {
  const subscription: NativeEventSubscription = AppState.addEventListener(
    'change',
    (state) => {
      if (state === 'active') {
        onForeground()
      }
    }
  )

  return {
    remove: () => {
      subscription.remove()
    },
  }
}
