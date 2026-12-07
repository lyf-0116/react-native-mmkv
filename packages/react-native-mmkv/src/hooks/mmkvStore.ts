import type { MMKV } from '../specs/MMKV.nitro'
import { registerMMKVForegroundListener } from './mmkvForeground'

/**
 * A raw change listener, equivalent to the callback passed to
 * `MMKV.addOnValueChangedListener`. It receives every changed key, one call
 * per write/remove/clear entry.
 */
export type MMKVKeyChangeListener = (key: string) => void

/**
 * A React `useSyncExternalStore` change callback.
 */
export type MMKVStoreChangeCallback = () => void

interface MMKVBus {
  readonly mmkv: MMKV
  refCount: number
  readonly rawListeners: Set<MMKVKeyChangeListener>
  readonly keySubscribers: Map<string, Set<MMKVStoreChangeCallback>>
  readonly keysSubscribers: Set<MMKVStoreChangeCallback>
  keysCache: string[] | undefined
  keysDirty: boolean
  nativeSubscription: { remove: () => void } | undefined
  foregroundSubscription: { remove: () => void } | undefined
}

/**
 * Every bus is scoped to exactly one MMKV instance. Caches and subscriptions
 * are never keyed by key alone, so two instances that happen to use the same
 * key name (e.g. a plaintext and an encrypted store) can never read each
 * other's values.
 */
const buses = new WeakMap<MMKV, MMKVBus>()

function createBus(mmkv: MMKV): MMKVBus {
  return {
    mmkv,
    refCount: 0,
    rawListeners: new Set(),
    keySubscribers: new Map(),
    keysSubscribers: new Set(),
    keysCache: undefined,
    keysDirty: true,
    nativeSubscription: undefined,
    foregroundSubscription: undefined,
  }
}

function getBus(mmkv: MMKV): MMKVBus {
  let bus = buses.get(mmkv)
  if (bus == null) {
    bus = createBus(mmkv)
    buses.set(mmkv, bus)
  }
  return bus
}

function dispatchKeyChange(bus: MMKVBus, key: string): void {
  bus.keysDirty = true

  // Preserve the exact per-key delivery semantics of the underlying storage
  // listener: every write reaches every raw listener with its key.
  bus.rawListeners.forEach((listener) => {
    listener(key)
  })

  // Notify the hooks watching this specific key.
  bus.keySubscribers.get(key)?.forEach((onStoreChange) => {
    onStoreChange()
  })

  // The key list may have changed (added/removed/cleared keys).
  bus.keysSubscribers.forEach((onStoreChange) => {
    onStoreChange()
  })
}

function refreshFromExternalChanges(bus: MMKVBus): void {
  // First ask the native/core layer to reload a file that was changed outside
  // this process (App Group directory, app extension, background service or
  // another tab). The subsequent snapshot reads then see the fresh values.
  bus.mmkv.checkContentChanged()

  bus.keysDirty = true

  // Every key hook invalidates its cached snapshot and lets React re-read.
  bus.keySubscribers.forEach((subscribers) => {
    subscribers.forEach((onStoreChange) => {
      onStoreChange()
    })
  })

  // The key-table hook recomputes its cached key list.
  bus.keysSubscribers.forEach((onStoreChange) => {
    onStoreChange()
  })
}

function attachSharedListeners(bus: MMKVBus): void {
  if (bus.nativeSubscription == null) {
    // One native listener per instance, shared by all hooks on that instance.
    // Without this, a screen rendering one hook per row (e.g. a 100+ key
    // debug table) would register one native listener per hook.
    bus.nativeSubscription = bus.mmkv.addOnValueChangedListener((key) => {
      dispatchKeyChange(bus, key)
    })
  }

  if (bus.foregroundSubscription == null) {
    bus.foregroundSubscription = registerMMKVForegroundListener(() => {
      refreshFromExternalChanges(bus)
    })
  }
}

function detachIfUnused(bus: MMKVBus): void {
  if (bus.refCount > 0) {
    return
  }
  bus.nativeSubscription?.remove()
  bus.nativeSubscription = undefined
  bus.foregroundSubscription?.remove()
  bus.foregroundSubscription = undefined
  buses.delete(bus.mmkv)
}

function retainBus(mmkv: MMKV): MMKVBus {
  const bus = getBus(mmkv)
  bus.refCount += 1
  attachSharedListeners(bus)
  return bus
}

function releaseBus(bus: MMKVBus): void {
  bus.refCount -= 1
  detachIfUnused(bus)
}

/**
 * Subscribe a raw `useMMKVListener` callback to every change on the instance.
 * The returned function unsubscribes.
 */
export function addMMKVValueListener(
  mmkv: MMKV,
  listener: MMKVKeyChangeListener
): () => void {
  const bus = retainBus(mmkv)
  bus.rawListeners.add(listener)

  return () => {
    bus.rawListeners.delete(listener)
    releaseBus(bus)
  }
}

/**
 * Subscribe a `useSyncExternalStore` callback to changes of a single key.
 */
export function subscribeMMKVKey(
  mmkv: MMKV,
  key: string,
  onStoreChange: MMKVStoreChangeCallback
): () => void {
  const bus = retainBus(mmkv)
  let subscribers = bus.keySubscribers.get(key)
  if (subscribers == null) {
    subscribers = new Set<MMKVStoreChangeCallback>()
    bus.keySubscribers.set(key, subscribers)
  }
  subscribers.add(onStoreChange)

  return () => {
    const current = bus.keySubscribers.get(key)
    current?.delete(onStoreChange)
    if (current != null && current.size === 0) {
      bus.keySubscribers.delete(key)
    }
    releaseBus(bus)
  }
}

/**
 * Subscribe a `useSyncExternalStore` callback to any key-list change.
 */
export function subscribeMMKVKeys(
  mmkv: MMKV,
  onStoreChange: MMKVStoreChangeCallback
): () => void {
  const bus = retainBus(mmkv)
  bus.keysSubscribers.add(onStoreChange)

  return () => {
    bus.keysSubscribers.delete(onStoreChange)
    releaseBus(bus)
  }
}

function hasSameKeys(previous: string[], next: string[]): boolean {
  return (
    previous.length === next.length &&
    previous.every((key, index) => key === next[index])
  )
}

/**
 * Returns a cached, referentially stable list of keys. The reference only
 * changes when the key set/order actually changes, so value-only writes do
 * not trigger a re-render of `useMMKVKeys` consumers.
 */
export function getMMKVKeysSnapshot(mmkv: MMKV): string[] {
  const bus = getBus(mmkv)

  if (!bus.keysDirty && bus.keysCache != null) {
    return bus.keysCache
  }

  const nextKeys = mmkv.getAllKeys()
  const previousKeys = bus.keysCache

  if (previousKeys != null && hasSameKeys(previousKeys, nextKeys)) {
    bus.keysDirty = false
    return previousKeys
  }

  bus.keysCache = nextKeys
  bus.keysDirty = false
  return nextKeys
}
