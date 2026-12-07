import type { AppStateStatus, NativeEventSubscription } from 'react-native'
import React from 'react'
import { AppState, Text } from 'react-native'
import { act, cleanup, render, renderHook } from '@testing-library/react-native'
import {
  createMMKV,
  useMMKVBuffer,
  useMMKVKeys,
  useMMKVListener,
  useMMKVString,
} from '..'
import type { MMKV } from '../specs/MMKV.nitro'

afterEach(() => {
  cleanup()
  jest.restoreAllMocks()
})

function captureAppStateChanges(): {
  emit: (state: AppStateStatus) => void
} {
  const listeners = new Set<(state: AppStateStatus) => void>()

  jest
    .spyOn(AppState, 'addEventListener')
    .mockImplementation((type, listener): NativeEventSubscription => {
      if (type === 'change') {
        listeners.add(listener as (state: AppStateStatus) => void)
      }
      return {
        remove: () => {
          listeners.delete(listener as (state: AppStateStatus) => void)
        },
      } as NativeEventSubscription
    })

  return {
    emit: (state) => {
      listeners.forEach((listener) => listener(state))
    },
  }
}

interface ExternalMMKVHarness {
  mmkv: MMKV
  values: Map<string, unknown>
  checkContentChanged: jest.Mock
}

function createExternalMMKV(
  initial: Record<string, unknown> = {}
): ExternalMMKVHarness {
  const values = new Map<string, unknown>(Object.entries(initial))
  const listeners = new Set<(key: string) => void>()
  const checkContentChanged = jest.fn()

  const mmkv = {
    id: 'external-mmkV-fake',
    addOnValueChangedListener: (listener: (key: string) => void) => {
      listeners.add(listener)
      return {
        remove: () => {
          listeners.delete(listener)
        },
      }
    },
    checkContentChanged,
    getAllKeys: () => Array.from(values.keys()),
    contains: (key: string) => values.has(key),
    getString: (key: string) => {
      const value = values.get(key)
      return typeof value === 'string' ? value : undefined
    },
    getBuffer: (key: string) => {
      const value = values.get(key)
      return value instanceof ArrayBuffer ? value.slice(0) : undefined
    },
    set: (key: string, value: unknown) => {
      values.set(key, value)
      listeners.forEach((listener) => listener(key))
    },
  } as unknown as MMKV

  return { mmkv, values, checkContentChanged }
}

test('useMMKVBuffer caches snapshots that return fresh ArrayBuffers', () => {
  const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {})

  const initialKey = new TextEncoder().encode('private-key-bytes').buffer
  const external = createExternalMMKV({ 'secure.privateKey': initialKey })

  let renderCount = 0
  const { result, rerender } = renderHook((_props: undefined) => {
    renderCount += 1
    return useMMKVBuffer('secure.privateKey', external.mmkv)
  })

  expect(result.current[0]).toBeInstanceOf(ArrayBuffer)
  expect(new TextDecoder().decode(result.current[0] as ArrayBuffer)).toBe(
    'private-key-bytes'
  )

  // The mount consistency check may re-read a fresh native ArrayBuffer once;
  // after that the cached reference keeps the hook stable.
  const settledRenderCount = renderCount

  rerender(undefined)
  expect(renderCount).toBe(settledRenderCount + 1)
  expect(
    consoleError.mock.calls.some(([message]) =>
      String(message).includes('getSnapshot should be cached')
    )
  ).toBe(false)

  const rendersBeforeChange = renderCount
  const rotatedKey = new TextEncoder().encode('rotated-key').buffer
  act(() => {
    external.mmkv.set('secure.privateKey', rotatedKey)
  })

  expect(new TextDecoder().decode(result.current[0] as ArrayBuffer)).toBe(
    'rotated-key'
  )
  expect(renderCount - rendersBeforeChange).toBe(1)
  expect(
    consoleError.mock.calls.some(([message]) =>
      String(message).includes('getSnapshot should be cached')
    )
  ).toBe(false)
})

test('a batch of 20 writes notifies the listener per key but renders the key table once', () => {
  const mmkv = createMMKV()
  const onKeyChange = jest.fn()
  let renderCount = 0

  const { result } = renderHook(() => {
    renderCount += 1
    useMMKVListener(onKeyChange, mmkv)
    return useMMKVKeys(mmkv)
  })

  const rendersAfterMount = renderCount
  expect(result.current).toEqual([])

  act(() => {
    for (let index = 0; index < 20; index += 1) {
      mmkv.set(`batch.key.${index}`, index)
    }
  })

  expect(onKeyChange).toHaveBeenCalledTimes(20)
  expect(onKeyChange.mock.calls.map((call) => call[0])).toEqual(
    Array.from({ length: 20 }, (_, index) => `batch.key.${index}`)
  )
  expect(result.current).toHaveLength(20)
  expect(renderCount - rendersAfterMount).toBe(1)
})

test('value-only writes keep the cached key-list reference and skip key-table renders', () => {
  const mmkv = createMMKV()
  for (let index = 0; index < 20; index += 1) {
    mmkv.set(`default.setting.${index}`, `value-${index}`)
  }

  let renderCount = 0
  const { result } = renderHook(() => {
    renderCount += 1
    return useMMKVKeys(mmkv)
  })

  const keysAfterMount = result.current
  const rendersAfterMount = renderCount
  expect(keysAfterMount).toHaveLength(20)

  act(() => {
    for (let index = 0; index < 20; index += 1) {
      mmkv.set(`default.setting.${index}`, `updated-${index}`)
    }
  })

  expect(result.current).toBe(keysAfterMount)
  expect(renderCount - rendersAfterMount).toBe(0)
})

test('returning to the foreground re-reads values written outside the process', () => {
  const appState = captureAppStateChanges()
  const external = createExternalMMKV({ 'settings.theme': 'light' })

  const { result } = renderHook(() =>
    useMMKVString('settings.theme', external.mmkv)
  )
  expect(result.current[0]).toBe('light')

  external.values.set('settings.theme', 'dark')

  act(() => {
    appState.emit('active')
  })

  expect(external.checkContentChanged).toHaveBeenCalledTimes(1)
  expect(result.current[0]).toBe('dark')
})

test('plaintext and encrypted instances never share values for colliding key names', () => {
  const plain = createMMKV({ id: 'feedback.isolation.plain' })
  const secure = createMMKV({
    id: 'feedback.isolation.secure',
    encryptionKey: '0123456789abcdef',
  })

  plain.set('shared.key', 'plain-secret')
  secure.set('shared.key', new TextEncoder().encode('encrypted-secret').buffer)

  const { result } = renderHook(() => ({
    plainValue: useMMKVString('shared.key', plain)[0],
    secureValue: useMMKVBuffer('shared.key', secure)[0],
  }))

  expect(result.current.plainValue).toBe('plain-secret')
  expect(result.current.secureValue).toBeInstanceOf(ArrayBuffer)
  expect(
    new TextDecoder().decode(result.current.secureValue as ArrayBuffer)
  ).toBe('encrypted-secret')

  act(() => {
    plain.set('shared.key', 'plain-updated')
  })
  expect(result.current.plainValue).toBe('plain-updated')
  expect(
    new TextDecoder().decode(result.current.secureValue as ArrayBuffer)
  ).toBe('encrypted-secret')

  act(() => {
    secure.set('shared.key', new TextEncoder().encode('rotated-secret').buffer)
  })
  expect(result.current.plainValue).toBe('plain-updated')
  expect(
    new TextDecoder().decode(result.current.secureValue as ArrayBuffer)
  ).toBe('rotated-secret')
})

test('useMMKVListener stops receiving events after unmount', () => {
  const mmkv = createMMKV()
  const listener = jest.fn()

  const { unmount } = renderHook(() => useMMKVListener(listener, mmkv))

  act(() => {
    mmkv.set('a', '1')
  })
  expect(listener).toHaveBeenCalledTimes(1)

  unmount()

  act(() => {
    mmkv.set('a', '2')
  })
  expect(listener).toHaveBeenCalledTimes(1)
})

test('a 120-row key table re-renders only the rows touched by a batch restore', () => {
  const mmkv = createMMKV()
  const rowCount = 120
  for (let index = 0; index < rowCount; index += 1) {
    mmkv.set(`debug.key.${index}`, `initial-${index}`)
  }

  const rowRenders = new Map<string, number>()

  const Row = React.memo(function Row({ rowKey }: { rowKey: string }) {
    const [value] = useMMKVString(rowKey, mmkv)
    rowRenders.set(rowKey, (rowRenders.get(rowKey) ?? 0) + 1)
    return <Text>{`${rowKey}:${value}`}</Text>
  })

  function DebugTable() {
    const keys = useMMKVKeys(mmkv)
    return (
      <>
        {keys.map((rowKey) => (
          <Row key={rowKey} rowKey={rowKey} />
        ))}
      </>
    )
  }

  render(<DebugTable />)

  expect(rowRenders.size).toBe(rowCount)
  expect([...rowRenders.values()].every((count) => count === 1)).toBe(true)

  act(() => {
    for (let index = 0; index < 20; index += 1) {
      mmkv.set(`debug.key.${index}`, `restored-${index}`)
    }
  })

  for (let index = 0; index < 20; index += 1) {
    expect(rowRenders.get(`debug.key.${index}`)).toBe(2)
  }
  for (let index = 20; index < rowCount; index += 1) {
    expect(rowRenders.get(`debug.key.${index}`)).toBe(1)
  }
})
