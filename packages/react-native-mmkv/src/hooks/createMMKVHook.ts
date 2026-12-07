import { useCallback, useRef, useSyncExternalStore } from 'react'
import { getDefaultMMKVInstance } from '../createMMKV/getDefaultMMKVInstance'
import type { MMKV } from '../specs/MMKV.nitro'
import { subscribeMMKVKey } from './mmkvStore'

const getServerSnapshot = () => undefined

interface CachedSnapshot<T> {
  mmkv: MMKV
  key: string
  value: T
}

export function createMMKVHook<
  T extends (boolean | number | string | ArrayBufferLike) | undefined,
  TSet extends T | undefined,
  TSetAction extends TSet | ((current: T) => TSet),
>(getter: (instance: MMKV, key: string) => T) {
  return (
    key: string,
    instance?: MMKV
  ): [value: T, setValue: (value: TSetAction) => void] => {
    const mmkv = instance ?? getDefaultMMKVInstance()

    // `useSyncExternalStore` requires `getSnapshot` to return a cached value:
    // calling a native getter (e.g. `getBuffer`) on every check returns a fresh
    // ArrayBuffer each time, which React treats as a changed snapshot and
    // re-renders in a loop ("The result of getSnapshot should be cached").
    const snapshotCache = useRef<CachedSnapshot<T> | null>(null)

    const getSnapshot = useCallback((): T => {
      const cached = snapshotCache.current
      if (cached != null && cached.mmkv === mmkv && cached.key === key) {
        return cached.value
      }
      const value = getter(mmkv, key)
      snapshotCache.current = { mmkv, key, value }
      return value
    }, [key, mmkv])

    const subscribe = useCallback(
      (onStoreChange: () => void) => {
        // The snapshot from the render phase may predate a write that raced
        // with listener setup. Drop it so React's post-subscription snapshot
        // check re-reads the current value.
        snapshotCache.current = null
        return subscribeMMKVKey(mmkv, key, () => {
          // The watched key changed (or the app returned to the foreground and
          // external writers may have touched it); force a fresh read on the
          // next `getSnapshot` call.
          snapshotCache.current = null
          onStoreChange()
        })
      },
      [mmkv, key]
    )

    const value = useSyncExternalStore(
      subscribe,
      getSnapshot,
      // There's no storage on the server, so a value is unset there, and while
      // the browser hydrates the server's HTML. React only calls this then, so
      // it never runs on native. Every getter returns `undefined` for an unset
      // value, so `T` always includes it.
      getServerSnapshot as () => T
    )

    // update value by user set
    const set = useCallback(
      (v: TSetAction) => {
        const newValue = typeof v === 'function' ? v(getter(mmkv, key)) : v
        switch (typeof newValue) {
          case 'number':
          case 'string':
          case 'boolean':
            mmkv.set(key, newValue)
            break
          case 'undefined':
            mmkv.remove(key)
            break
          case 'object':
            if (newValue instanceof ArrayBuffer) {
              mmkv.set(key, newValue)
              break
            } else {
              throw new Error(
                `MMKV: Type object (${newValue}) is not supported!`
              )
            }
          default:
            throw new Error(`MMKV: Type ${typeof newValue} is not supported!`)
        }
      },
      [key, mmkv]
    )

    return [value, set]
  }
}
