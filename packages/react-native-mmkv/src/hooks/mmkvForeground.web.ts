import type { MMKVForegroundSubscription } from './mmkvForeground'

/**
 * Web counterpart of {@link ./mmkvForeground.ts}.
 *
 * Other browser tabs/windows share the same `localStorage` and writes from
 * another page only arrive as `storage` events, while returning to a tab fires
 * `visibilitychange`/`focus`. In all cases the hooks re-read their snapshots.
 */
export function registerMMKVForegroundListener(
  onForeground: () => void
): MMKVForegroundSubscription {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return {
      remove: () => {},
    }
  }

  const handleVisibilityChange = () => {
    if (document.visibilityState === 'visible') {
      onForeground()
    }
  }
  const handleFocus = () => {
    onForeground()
  }
  const handleStorageChange = (_event: StorageEvent) => {
    // A value was written by another tab/window (or an external storage
    // writer). Re-read every cached snapshot on this instance.
    onForeground()
  }

  document.addEventListener('visibilitychange', handleVisibilityChange)
  window.addEventListener('focus', handleFocus)
  window.addEventListener('storage', handleStorageChange)

  return {
    remove: () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange)
      window.removeEventListener('focus', handleFocus)
      window.removeEventListener('storage', handleStorageChange)
    },
  }
}
