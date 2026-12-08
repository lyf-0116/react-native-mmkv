/* eslint-disable no-bitwise */
import type { Configuration, EncryptionType } from '../specs/MMKVFactory.nitro'

export const DEFAULT_MMKV_INSTANCE_ID = 'mmkv.default'

export interface KeyDescriptor {
  readonly hasKey: boolean
  readonly encryptionKey: string | undefined
  readonly encryptionType: EncryptionType
}

export function resolveKeyDescriptor(
  configuration: Configuration
): KeyDescriptor {
  const encryptionKey = configuration.encryptionKey
  const hasKey = encryptionKey != null && encryptionKey.length > 0
  return {
    hasKey,
    encryptionKey: hasKey ? encryptionKey : undefined,
    encryptionType: configuration.encryptionType ?? 'AES-128',
  }
}

export function keyDescriptorsEqual(
  left: KeyDescriptor,
  right: KeyDescriptor
): boolean {
  return (
    left.hasKey === right.hasKey &&
    left.encryptionKey === right.encryptionKey &&
    left.encryptionType === right.encryptionType
  )
}

export interface StorageIdentity {
  readonly id: string
  readonly path: string
  readonly identityKey: string
}

export function resolveStorageIdentity(
  configuration: Configuration,
  baseDirectory = ''
): StorageIdentity {
  const path = configuration.path ?? baseDirectory
  return {
    id: configuration.id,
    path,
    identityKey: `${path}\u0000${configuration.id}`,
  }
}

export function fingerprintSecret(value: string): string {
  let hash = 0x811c9dc5
  for (let index = 0; index < value.length; index += 1) {
    hash = Math.imul(hash ^ value.charCodeAt(index), 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

export function keyFingerprint(key: KeyDescriptor): string {
  if (!key.hasKey || key.encryptionKey == null) {
    return 'plain'
  }
  return `${key.encryptionType}:${fingerprintSecret(key.encryptionKey)}:${
    key.encryptionKey.length
  }`
}

let handleSequence = 0

export function createHandleId(): string {
  handleSequence += 1
  const random = Math.random().toString(36).slice(2, 10)
  return `mmkv-handle-${handleSequence}-${random}`
}
