import type { MMKV } from '../specs/MMKV.nitro'
import type { Configuration } from '../specs/MMKVFactory.nitro'
import {
  createHandleId,
  keyDescriptorsEqual,
  keyFingerprint,
  resolveKeyDescriptor,
  resolveStorageIdentity,
  type KeyDescriptor,
  type StorageIdentity,
} from './mmkvIdentity'
import {
  clearMMKVOperationLog,
  getMMKVOperationLog,
  recordMMKVOperation,
  type MMKVOperationRecord,
} from './mmkvOperationLog'

export const MANAGED_MMKV_ENTRY = Symbol('managedMMKVEntry')
export const MANAGED_MMKV_BACKEND = Symbol('managedMMKVBackend')

export class MMKVCoordinationError extends Error {
  readonly identity: StorageIdentity | undefined

  constructor(message: string, cause?: unknown, identity?: StorageIdentity) {
    super(message, { cause })
    this.name = 'MMKVCoordinationError'
    this.identity = identity
  }
}

export interface MMKVStorageEntry {
  readonly identity: StorageIdentity
  readonly backend: MMKV
  handle: MMKV
  readonly handleId: string
  key: KeyDescriptor
  keyVersion: number
  keyFingerprint: string
  readonly keyVersions: Map<string, number>
  readonly knownKeys: Set<string>
  readonly openedAt: number
  openCount: number
  lastRotatedAt?: number
}

export interface MMKVStorageInspection {
  readonly identity: StorageIdentity
  readonly keyVersion: number
  readonly keyFingerprint: string
  readonly encrypted: boolean
  readonly diskKeys: string[]
  readonly trackedKeys: string[]
  readonly missingOnDisk: string[]
  readonly extraOnDisk: string[]
  readonly operationCount: number
  readonly recentOperations: MMKVOperationRecord[]
}

export interface OpenManagedMMKVOptions {
  createBackend: (configuration: Configuration) => MMKV
  baseDirectory?: string
}

type InstrumentedOperation =
  | 'set'
  | 'getString'
  | 'getNumber'
  | 'getBoolean'
  | 'getBuffer'
  | 'contains'
  | 'remove'
  | 'getAllKeys'
  | 'clearAll'
  | 'trim'
  | 'checkContentChanged'
  | 'addOnValueChangedListener'
  | 'importAllFrom'

const KEYED_OPERATIONS = new Set<InstrumentedOperation>([
  'set',
  'getString',
  'getNumber',
  'getBoolean',
  'getBuffer',
  'contains',
  'remove',
])

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function safeInstanceId(backend: MMKV): string {
  try {
    return backend.id
  } catch {
    return 'unknown'
  }
}

function logicalKeyForOperation(
  operation: InstrumentedOperation,
  args: readonly unknown[]
): string | undefined {
  if (!KEYED_OPERATIONS.has(operation)) {
    return undefined
  }
  const key = args[0]
  return typeof key === 'string' ? key : undefined
}

function valueTypeForSet(value: unknown): string | undefined {
  if (value instanceof ArrayBuffer) {
    return 'ArrayBuffer'
  }
  if (value instanceof SharedArrayBuffer) {
    return 'SharedArrayBuffer'
  }
  return typeof value
}

function recordEntryOperation(
  entry: MMKVStorageEntry,
  operation: string,
  details: {
    durationMicroseconds?: number
    logicalKey?: string
    valueType?: string
    outcome?: MMKVOperationRecord['outcome']
    message?: string
  } = {}
): void {
  recordMMKVOperation({
    durationMicroseconds: details.durationMicroseconds ?? 0,
    storageIdentity: entry.identity.identityKey,
    instanceId: safeInstanceId(entry.backend),
    handleId: entry.handleId,
    keyVersion: entry.keyVersion,
    keyFingerprint: entry.keyFingerprint,
    operation,
    logicalKey: details.logicalKey,
    valueType: details.valueType,
    outcome: details.outcome ?? 'ok',
    message: details.message,
  })
}

function invokeInstrumentedOperation<R>(
  entry: MMKVStorageEntry,
  operation: InstrumentedOperation,
  args: readonly unknown[],
  method: (...args: unknown[]) => R
): R {
  const startedAt = performance.now()
  const logicalKey = logicalKeyForOperation(operation, args)
  const valueType = operation === 'set' ? valueTypeForSet(args[1]) : undefined

  let result: R
  try {
    result = method(...args)
  } catch (error) {
    recordEntryOperation(entry, operation, {
      durationMicroseconds: Math.max(
        0,
        Math.round((performance.now() - startedAt) * 1000)
      ),
      logicalKey,
      valueType,
      outcome: 'error',
      message: errorMessage(error),
    })
    throw error
  }

  const durationMicroseconds = Math.max(
    0,
    Math.round((performance.now() - startedAt) * 1000)
  )
  const outcome: MMKVOperationRecord['outcome'] =
    result === undefined ? 'missing' : 'ok'

  recordEntryOperation(entry, operation, {
    durationMicroseconds,
    logicalKey,
    valueType,
    outcome,
  })

  if (operation === 'set' && logicalKey != null) {
    entry.knownKeys.add(logicalKey)
  } else if (operation === 'remove' && result === true && logicalKey != null) {
    entry.knownKeys.delete(logicalKey)
  } else if (operation === 'clearAll') {
    entry.knownKeys.clear()
  }

  return result
}

export function rotateEntryKey(
  entry: MMKVStorageEntry,
  nextKey: KeyDescriptor,
  source: 'hook' | 'open-config' | 'api' = 'api'
): void {
  const previousVersion = entry.keyVersion
  const previousFingerprint = entry.keyFingerprint
  const startedAt = performance.now()

  try {
    if (nextKey.hasKey && nextKey.encryptionKey != null) {
      entry.backend.encrypt(nextKey.encryptionKey, nextKey.encryptionType)
    } else {
      entry.backend.decrypt()
    }
  } catch (error) {
    recordEntryOperation(entry, 'rotate', {
      durationMicroseconds: Math.max(
        0,
        Math.round((performance.now() - startedAt) * 1000)
      ),
      outcome: 'error',
      message: errorMessage(error),
    })
    throw new MMKVCoordinationError(
      `Failed to rotate MMKV key for "${entry.identity.id}" ` +
        `(storage=${entry.identity.identityKey}, version=${previousVersion} -> ${
          previousVersion + 1
        }, source=${source}). The previous key version remains active.`,
      error,
      entry.identity
    )
  }

  entry.key = nextKey
  entry.keyVersion += 1
  entry.keyFingerprint = keyFingerprint(nextKey)
  entry.keyVersions.set(entry.keyFingerprint, entry.keyVersion)
  entry.lastRotatedAt = Date.now()

  recordEntryOperation(entry, 'rotate', {
    durationMicroseconds: Math.max(
      0,
      Math.round((performance.now() - startedAt) * 1000)
    ),
    message: `key version ${previousVersion}(${previousFingerprint}) -> ${entry.keyVersion}(${entry.keyFingerprint}) source=${source}`,
  })
}

export function unwrapManagedMMKV(mmkv: MMKV): MMKV {
  const candidate = mmkv as MMKV & {
    [MANAGED_MMKV_BACKEND]?: MMKV
  }
  return candidate[MANAGED_MMKV_BACKEND] ?? mmkv
}

export function getManagedEntry(mmkv: MMKV): MMKVStorageEntry | undefined {
  const candidate = mmkv as MMKV & {
    [MANAGED_MMKV_ENTRY]?: MMKVStorageEntry
  }
  return candidate[MANAGED_MMKV_ENTRY]
}

export function createManagedMMKVHandle(entry: MMKVStorageEntry): MMKV {
  const backend = entry.backend
  const run = <A extends readonly unknown[], R>(
    operation: InstrumentedOperation,
    method: (...args: A) => R,
    args: A
  ): R =>
    invokeInstrumentedOperation(
      entry,
      operation,
      args,
      method as unknown as (...args: unknown[]) => R
    )

  const handle = {
    get id(): string {
      return backend.id
    },
    get length(): number {
      return backend.length
    },
    get size(): number {
      return backend.size
    },
    get byteSize(): number {
      return backend.byteSize
    },
    get isReadOnly(): boolean {
      return backend.isReadOnly
    },
    get isEncrypted(): boolean {
      return backend.isEncrypted
    },
    name: backend.name,
    set: (key: string, value: boolean | string | number | ArrayBuffer) =>
      run('set', backend.set.bind(backend), [key, value] as const),
    getBoolean: (key: string) =>
      run('getBoolean', backend.getBoolean.bind(backend), [key] as const),
    getString: (key: string) =>
      run('getString', backend.getString.bind(backend), [key] as const),
    getNumber: (key: string) =>
      run('getNumber', backend.getNumber.bind(backend), [key] as const),
    getBuffer: (key: string) =>
      run('getBuffer', backend.getBuffer.bind(backend), [key] as const),
    contains: (key: string) =>
      run('contains', backend.contains.bind(backend), [key] as const),
    remove: (key: string) =>
      run('remove', backend.remove.bind(backend), [key] as const),
    getAllKeys: () =>
      run('getAllKeys', backend.getAllKeys.bind(backend), [] as const),
    clearAll: () =>
      run('clearAll', backend.clearAll.bind(backend), [] as const),
    recrypt: (key: string | undefined) => {
      if (key == null) {
        rotateEntryKey(
          entry,
          { ...entry.key, hasKey: false, encryptionKey: undefined },
          'api'
        )
      } else {
        rotateEntryKey(
          entry,
          resolveKeyDescriptor({ id: entry.identity.id, encryptionKey: key }),
          'api'
        )
      }
    },
    encrypt: (key: string, encryptionType?: Configuration['encryptionType']) =>
      rotateEntryKey(
        entry,
        resolveKeyDescriptor({
          id: entry.identity.id,
          encryptionKey: key,
          encryptionType,
        }),
        'api'
      ),
    decrypt: () =>
      rotateEntryKey(
        entry,
        { ...entry.key, hasKey: false, encryptionKey: undefined },
        'api'
      ),
    trim: () => run('trim', backend.trim.bind(backend), [] as const),
    checkContentChanged: () =>
      run(
        'checkContentChanged',
        backend.checkContentChanged.bind(backend),
        [] as const
      ),
    addOnValueChangedListener: (onValueChanged: (key: string) => void) =>
      run(
        'addOnValueChangedListener',
        backend.addOnValueChangedListener.bind(backend),
        [onValueChanged] as const
      ),
    importAllFrom: (other: MMKV) =>
      run('importAllFrom', backend.importAllFrom.bind(backend), [
        unwrapManagedMMKV(other),
      ] as const),
    equals: (other: MMKV): boolean =>
      backend.equals(unwrapManagedMMKV(other) as Parameters<MMKV['equals']>[0]),
    dispose: () => {},
  } satisfies MMKV

  Object.defineProperty(handle, MANAGED_MMKV_ENTRY, {
    value: entry,
    configurable: false,
    enumerable: false,
  })
  Object.defineProperty(handle, MANAGED_MMKV_BACKEND, {
    value: backend,
    configurable: false,
    enumerable: false,
  })

  return handle
}

export class MMKVRegistry {
  private readonly entries = new Map<string, MMKVStorageEntry>()

  open(configuration: Configuration, options: OpenManagedMMKVOptions): MMKV {
    const identity = resolveStorageIdentity(
      configuration,
      options.baseDirectory ?? ''
    )
    const existing = this.entries.get(identity.identityKey)
    if (existing != null) {
      existing.openCount += 1
      this.reconcileConfiguration(existing, configuration)
      recordEntryOperation(existing, 'open-reuse', {
        outcome: 'ok',
        message: `openCount=${existing.openCount}`,
      })
      return existing.handle
    }

    const key = resolveKeyDescriptor(configuration)
    const keyVersion = key.hasKey ? 1 : 0
    const keyFingerprintValue = keyFingerprint(key)

    let backend: MMKV
    try {
      backend = options.createBackend(configuration)
    } catch (cause) {
      recordMMKVOperation({
        durationMicroseconds: 0,
        storageIdentity: identity.identityKey,
        instanceId: identity.id,
        handleId: 'unopened',
        keyVersion,
        keyFingerprint: keyFingerprintValue,
        operation: 'open',
        outcome: 'error',
        message: errorMessage(cause),
      })
      throw new MMKVCoordinationError(
        `Failed to open MMKV storage "${identity.id}" at "${identity.path}" ` +
          `with key version ${keyVersion} (${keyFingerprintValue}).`,
        cause,
        identity
      )
    }

    const entry: MMKVStorageEntry = {
      identity,
      backend,
      handle: undefined as unknown as MMKV,
      handleId: createHandleId(),
      key,
      keyVersion,
      keyFingerprint: keyFingerprintValue,
      keyVersions: new Map([[keyFingerprintValue, keyVersion]]),
      knownKeys: new Set(),
      openedAt: Date.now(),
      openCount: 1,
    }
    entry.handle = createManagedMMKVHandle(entry)
    this.entries.set(identity.identityKey, entry)

    recordEntryOperation(entry, 'open', {
      outcome: 'ok',
      message: `created=${safeInstanceId(backend)}`,
    })

    return entry.handle
  }

  private reconcileConfiguration(
    entry: MMKVStorageEntry,
    configuration: Configuration
  ): void {
    const requestedKey = resolveKeyDescriptor(configuration)
    if (keyDescriptorsEqual(entry.key, requestedKey)) {
      return
    }

    const requestedFingerprint = keyFingerprint(requestedKey)
    const knownVersion = entry.keyVersions.get(requestedFingerprint)
    if (knownVersion != null && knownVersion < entry.keyVersion) {
      recordEntryOperation(entry, 'key-config-stale', {
        outcome: 'ok',
        message:
          `requested ${requestedFingerprint}@v${knownVersion} is older than ` +
          `active ${entry.keyFingerprint}@v${entry.keyVersion}; keeping authoritative key`,
      })
      return
    }

    rotateEntryKey(entry, requestedKey, 'open-config')
  }

  inspect(): MMKVStorageInspection[] {
    return [...this.entries.values()].map((entry) => {
      let diskKeys: string[] = []
      let encrypted = false
      try {
        diskKeys = entry.backend.getAllKeys()
        encrypted = entry.backend.isEncrypted
      } catch (error) {
        recordEntryOperation(entry, 'inspect-disk', {
          outcome: 'error',
          message: errorMessage(error),
        })
      }

      const diskKeySet = new Set(diskKeys)
      const trackedKeys = [...entry.knownKeys].sort()
      const sortedDiskKeys = [...diskKeys].sort()
      return {
        identity: entry.identity,
        keyVersion: entry.keyVersion,
        keyFingerprint: entry.keyFingerprint,
        encrypted,
        diskKeys: sortedDiskKeys,
        trackedKeys,
        missingOnDisk: trackedKeys.filter((key) => !diskKeySet.has(key)),
        extraOnDisk: sortedDiskKeys.filter((key) => !entry.knownKeys.has(key)),
        operationCount: getMMKVOperationLog(entry.identity.identityKey).length,
        recentOperations: getMMKVOperationLog(entry.identity.identityKey).slice(
          -20
        ),
      }
    })
  }

  getOperationLog(storageIdentity?: string): MMKVOperationRecord[] {
    return getMMKVOperationLog(storageIdentity)
  }

  reset(): void {
    this.entries.clear()
    clearMMKVOperationLog()
  }

  deleteStorageById(id: string): void {
    for (const [identityKey, entry] of this.entries) {
      if (entry.identity.id === id) {
        this.entries.delete(identityKey)
        clearMMKVOperationLog(identityKey)
      }
    }
  }
}

export const mmkvRegistry = new MMKVRegistry()

export function createMMKVRegistry(): MMKVRegistry {
  return new MMKVRegistry()
}
