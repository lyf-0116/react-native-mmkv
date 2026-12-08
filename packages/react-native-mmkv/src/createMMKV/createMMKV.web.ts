import type { MMKV } from '../specs/MMKV.nitro'
import type { Configuration } from '../specs/MMKVFactory.nitro'
import { createTextDecoder } from '../web/createTextDecoder'
import { createTextEncoder } from '../web/createTextEncoder'
import {
  getLocalStorage,
  LOCAL_STORAGE_KEY_WILDCARD,
} from '../web/getLocalStorage'
import {
  decodeWebRecord,
  encodeWebRecord,
  type WebKeyMaterial,
} from '../web/keyedEnvelope'
import {
  DEFAULT_MMKV_INSTANCE_ID,
  keyFingerprint,
  resolveKeyDescriptor,
  type KeyDescriptor,
} from './mmkvIdentity'
import { mmkvRegistry } from './mmkvRegistry'

export interface WebStorageLike {
  readonly length: number
  key(index: number): string | null
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

function keyMaterialFromDescriptor(descriptor: KeyDescriptor): WebKeyMaterial {
  return {
    encryptionKey: descriptor.encryptionKey,
    encryptionType: descriptor.encryptionType,
    keyFingerprint: keyFingerprint(descriptor),
  }
}

export function createWebMMKVBackend(
  config: Configuration,
  storageOverride?: WebStorageLike
): MMKV {
  const storage: WebStorageLike = storageOverride ?? getLocalStorage()
  const textEncoder = createTextEncoder()
  const textDecoder = createTextDecoder()
  const listeners = new Set<(key: string) => void>()
  let keyMaterial = keyMaterialFromDescriptor(resolveKeyDescriptor(config))

  if (config.id.includes(LOCAL_STORAGE_KEY_WILDCARD)) {
    throw new Error('MMKV: `id` cannot contain the backslash character (`\\`)!')
  }

  const keyPrefix = `${config.id}${LOCAL_STORAGE_KEY_WILDCARD}`
  const prefixedKey = (key: string): string => {
    if (key.includes(LOCAL_STORAGE_KEY_WILDCARD)) {
      throw new Error(
        'MMKV: `key` cannot contain the backslash character (`\\`)!'
      )
    }
    return `${keyPrefix}${key}`
  }

  const callListeners = (key: string): void => {
    listeners.forEach((listener) => listener(key))
  }

  const getAllKeys = (): string[] => {
    const keys: string[] = []
    for (let index = 0; index < storage.length; index += 1) {
      const storageKey = storage.key(index)
      if (storageKey != null) {
        keys.push(storageKey)
      }
    }
    return keys
      .filter((storageKey) => storageKey.startsWith(keyPrefix))
      .map((storageKey) => storageKey.slice(keyPrefix.length))
  }

  const readDecoded = (key: string) => {
    const raw = storage.getItem(prefixedKey(key))
    if (raw == null) {
      return undefined
    }
    return decodeWebRecord(raw, keyMaterial)
  }

  const decodeToText = (key: string): string | undefined => {
    const decoded = readDecoded(key)
    if (decoded == null) {
      return undefined
    }
    if (typeof decoded.value === 'string') {
      return decoded.value
    }
    if (typeof decoded.value === 'number') {
      return String(decoded.value)
    }
    if (typeof decoded.value === 'boolean') {
      return decoded.value ? 'true' : 'false'
    }
    return textDecoder.decode(decoded.value)
  }

  const rekey = (nextMaterial: WebKeyMaterial): void => {
    const logicalKeys = getAllKeys()
    const stagedRecords: Array<[string, string]> = []

    for (const logicalKey of logicalKeys) {
      const storageKey = prefixedKey(logicalKey)
      const raw = storage.getItem(storageKey)
      if (raw == null) {
        continue
      }
      const decoded = decodeWebRecord(raw, keyMaterial)
      stagedRecords.push([
        storageKey,
        encodeWebRecord(decoded.value, nextMaterial),
      ])
    }

    for (const [storageKey, encodedRecord] of stagedRecords) {
      storage.setItem(storageKey, encodedRecord)
    }
    keyMaterial = nextMaterial
  }

  const handleCrossTabStorage = (event: StorageEvent): void => {
    if (event.key == null || !event.key.startsWith(keyPrefix)) {
      return
    }
    callListeners(event.key.slice(keyPrefix.length))
  }

  if (
    typeof window !== 'undefined' &&
    typeof window.addEventListener === 'function'
  ) {
    window.addEventListener('storage', handleCrossTabStorage)
  }

  return {
    id: config.id,
    get length(): number {
      return getAllKeys().length
    },
    get size(): number {
      return this.byteSize
    },
    get byteSize(): number {
      return getAllKeys().reduce((total, key) => {
        const value = storage.getItem(prefixedKey(key)) ?? ''
        return total + value.length
      }, 0)
    },
    isReadOnly: false,
    get isEncrypted(): boolean {
      return keyMaterial.encryptionKey != null
    },
    clearAll: () => {
      for (const key of getAllKeys()) {
        storage.removeItem(prefixedKey(key))
        callListeners(key)
      }
    },
    remove: (key) => {
      const storageKey = prefixedKey(key)
      storage.removeItem(storageKey)
      const wasRemoved = storage.getItem(storageKey) === null
      if (wasRemoved) {
        callListeners(key)
      }
      return wasRemoved
    },
    set: (key, value) => {
      if (key === '') {
        throw new Error('Cannot set a value for an empty key!')
      }
      storage.setItem(prefixedKey(key), encodeWebRecord(value, keyMaterial))
      callListeners(key)
    },
    getString: (key) => decodeToText(key),
    getNumber: (key) => {
      const decoded = readDecoded(key)
      if (decoded == null) {
        return undefined
      }
      if (decoded.kind === 'number' && typeof decoded.value === 'number') {
        return decoded.value
      }
      const text = decodeToText(key)
      return text == null ? undefined : Number(text)
    },
    getBoolean: (key) => {
      const decoded = readDecoded(key)
      if (decoded == null) {
        return undefined
      }
      if (decoded.kind === 'boolean' && typeof decoded.value === 'boolean') {
        return decoded.value
      }
      return decodeToText(key) === 'true'
    },
    getBuffer: (key) => {
      const decoded = readDecoded(key)
      if (decoded == null) {
        return undefined
      }
      if (decoded.value instanceof ArrayBuffer) {
        return decoded.value
      }
      const bytes = textEncoder.encode(decodeToText(key) ?? '')
      return bytes.buffer.slice(
        bytes.byteOffset,
        bytes.byteOffset + bytes.byteLength
      ) as ArrayBuffer
    },
    getAllKeys,
    contains: (key) => storage.getItem(prefixedKey(key)) != null,
    recrypt: (key: string | undefined) => {
      if (key == null) {
        rekey(
          keyMaterialFromDescriptor({
            hasKey: false,
            encryptionKey: undefined,
            encryptionType: keyMaterial.encryptionType,
          })
        )
      } else {
        rekey(
          keyMaterialFromDescriptor(
            resolveKeyDescriptor({ id: config.id, encryptionKey: key })
          )
        )
      }
    },
    encrypt: (
      key: string,
      encryptionType?: Configuration['encryptionType']
    ) => {
      rekey(
        keyMaterialFromDescriptor(
          resolveKeyDescriptor({
            id: config.id,
            encryptionKey: key,
            encryptionType,
          })
        )
      )
    },
    decrypt: () => {
      rekey(
        keyMaterialFromDescriptor({
          hasKey: false,
          encryptionKey: undefined,
          encryptionType: keyMaterial.encryptionType,
        })
      )
    },
    trim: () => {},
    checkContentChanged: () => {},
    addOnValueChangedListener: (listener) => {
      listeners.add(listener)
      return {
        remove: () => {
          listeners.delete(listener)
        },
      }
    },
    importAllFrom(other) {
      let imported = 0
      for (const key of other.getAllKeys()) {
        const data = other.getBuffer(key)
        if (data != null) {
          this.set(key, data)
          imported += 1
        }
      }
      return imported
    },
    equals: () => false,
    name: 'MMKV',
    dispose: () => {
      if (
        typeof window !== 'undefined' &&
        typeof window.removeEventListener === 'function'
      ) {
        window.removeEventListener('storage', handleCrossTabStorage)
      }
    },
  } satisfies MMKV
}

export function createMMKV(
  config: Configuration = { id: DEFAULT_MMKV_INSTANCE_ID }
): MMKV {
  if (config.path != null) {
    throw new Error("MMKV: 'path' is not supported on Web!")
  }

  return mmkvRegistry.open(config, {
    createBackend: (resolvedConfig) => createWebMMKVBackend(resolvedConfig),
  })
}
