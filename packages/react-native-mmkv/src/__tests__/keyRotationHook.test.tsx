import { act, renderHook } from '@testing-library/react-native'
import { createMMKV, useMMKV } from '..'
import type { Configuration } from '../specs/MMKVFactory.nitro'
import { getDefaultMMKVInstance } from '../createMMKV/getDefaultMMKVInstance'
import { getManagedEntry, mmkvRegistry } from '../createMMKV/mmkvRegistry'
import {
  keyFingerprint,
  resolveKeyDescriptor,
  DEFAULT_MMKV_INSTANCE_ID,
} from '../createMMKV/mmkvIdentity'

afterEach(() => {
  jest.restoreAllMocks()
})

test('useMMKV rotates the same storage handle when the key changes', () => {
  const oldKey = '0123456789abcdef'
  const newKey = 'fedcba9876543210'
  const oldConfiguration = {
    id: 'hook-key-rotation',
    encryptionKey: oldKey,
  }
  const newConfiguration = {
    id: 'hook-key-rotation',
    encryptionKey: newKey,
  }

  const configurationRef: { current: Configuration } = {
    current: oldConfiguration,
  }
  const { result, rerender } = renderHook(() =>
    useMMKV(configurationRef.current)
  )

  const initialInstance = result.current
  act(() => {
    initialInstance.set('profile.name', 'Ada Lovelace')
    initialInstance.set('profile.version', 7)
  })

  expect(initialInstance.getString('profile.name')).toBe('Ada Lovelace')
  expect(initialInstance.getNumber('profile.version')).toBe(7)

  configurationRef.current = newConfiguration
  rerender(undefined)

  expect(result.current).toBe(initialInstance)
  expect(result.current.getString('profile.name')).toBe('Ada Lovelace')
  expect(result.current.getNumber('profile.version')).toBe(7)

  const entry = getManagedEntry(result.current)
  expect(entry).toBeDefined()
  expect(entry?.keyVersion).toBe(2)
  expect(entry?.keyFingerprint).toBe(
    keyFingerprint(resolveKeyDescriptor(newConfiguration))
  )
  const operationLog = mmkvRegistry.getOperationLog(entry?.identity.identityKey)
  expect(
    operationLog.some(
      (record) => record.operation === 'rotate' && record.keyVersion === 2
    )
  ).toBe(true)
})

test('default instance and explicit default-id configuration share identity', () => {
  const defaultInstance = getDefaultMMKVInstance()
  const explicitDefault = createMMKV({ id: DEFAULT_MMKV_INSTANCE_ID })
  const customInstance = createMMKV({ id: 'hook-default-custom-identity' })

  expect(getManagedEntry(defaultInstance)).toBe(
    getManagedEntry(explicitDefault)
  )
  expect(getManagedEntry(defaultInstance)).not.toBe(
    getManagedEntry(customInstance)
  )

  act(() => {
    defaultInstance.set('default-shared-value', 'from-default-path')
  })

  expect(explicitDefault.getString('default-shared-value')).toBe(
    'from-default-path'
  )

  act(() => {
    customInstance.set('default-shared-value', 'from-custom-id')
  })

  expect(defaultInstance.getString('default-shared-value')).toBe(
    'from-default-path'
  )
  expect(customInstance.getString('default-shared-value')).toBe(
    'from-custom-id'
  )
})
