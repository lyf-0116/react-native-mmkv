import { useCallback, useSyncExternalStore } from 'react'
import type { MMKV } from '../specs/MMKV.nitro'
import { getDefaultMMKVInstance } from '../createMMKV/getDefaultMMKVInstance'
import { getMMKVKeysSnapshot, subscribeMMKVKeys } from './mmkvStore'

const SERVER_KEYS: readonly string[] = []

/**
 * Get a list of all keys that exist in the given MMKV {@linkcode instance}.
 * The keys update when new keys are added or removed.
 * @param instance The instance to listen to changes to (or the default instance)
 *
 * @example
 * ```ts
 * useMMKVKeys(instance)
 * ```
 */
export function useMMKVKeys(instance?: MMKV): string[] {
  const mmkv = instance ?? getDefaultMMKVInstance()

  const getSnapshot = useCallback(() => getMMKVKeysSnapshot(mmkv), [mmkv])
  const subscribe = useCallback(
    (onStoreChange: () => void) => subscribeMMKVKeys(mmkv, onStoreChange),
    [mmkv]
  )

  return useSyncExternalStore(
    subscribe,
    getSnapshot,
    () => SERVER_KEYS as string[]
  )
}
