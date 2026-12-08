/* eslint-disable no-bitwise */
import type { MMKV } from '../specs/MMKV.nitro'
import type { Configuration } from '../specs/MMKVFactory.nitro'
import { createMMKVRegistry } from '../createMMKV/mmkvRegistry'

type FakeValue = string | number | boolean | ArrayBuffer

interface FakeDiskRecord {
  readonly value: FakeValue
  readonly keyVersion: number
  readonly keyFingerprint: string
}

function cloneValue(value: FakeValue): FakeValue {
  return value instanceof ArrayBuffer ? value.slice(0) : value
}

class FakeEncryptedMMKV {
  readonly name = 'FakeEncryptedMMKV'
  readonly isReadOnly = false

  private readonly values = new Map<string, FakeValue>()
  private readonly listeners = new Set<(key: string) => void>()
  private cryptKey: string | undefined
  private keyVersion: number

  constructor(
    private readonly configuration: Configuration,
    private readonly disk: Map<string, FakeDiskRecord>
  ) {
    this.cryptKey = configuration.encryptionKey
    this.keyVersion = configuration.encryptionKey != null ? 1 : 0

    for (const [key, record] of disk) {
      if (record.keyFingerprint !== this.fingerprint()) {
        throw new Error(
          `MMKV open failed: key version mismatch for "${configuration.id}" ` +
            `(requested=${this.fingerprint()}, disk=${record.keyFingerprint})`
        )
      }
      this.values.set(key, cloneValue(record.value))
    }
  }

  get id(): string {
    return this.configuration.id
  }

  get isEncrypted(): boolean {
    return this.cryptKey != null
  }

  get length(): number {
    return this.values.size
  }

  get size(): number {
    return this.byteSize
  }

  get byteSize(): number {
    let bytes = 0
    for (const value of this.values.values()) {
      if (value instanceof ArrayBuffer) {
        bytes += value.byteLength
      } else {
        bytes += String(value).length
      }
    }
    return bytes
  }

  private fingerprint(): string {
    return this.cryptKey ?? 'plain'
  }

  private persist(key: string, value: FakeValue): void {
    this.disk.set(key, {
      value: cloneValue(value),
      keyVersion: this.keyVersion,
      keyFingerprint: this.fingerprint(),
    })
  }

  private notify(key: string): void {
    this.listeners.forEach((listener) => listener(key))
  }

  set(key: string, value: boolean | string | number | ArrayBuffer): void {
    if (key === '') {
      throw new Error('Cannot set a value for an empty key!')
    }
    this.values.set(key, value)
    this.persist(key, value)
    this.notify(key)
  }

  getString(key: string): string | undefined {
    const value = this.values.get(key)
    return typeof value === 'string' ? value : undefined
  }

  getNumber(key: string): number | undefined {
    const value = this.values.get(key)
    return typeof value === 'number' ? value : undefined
  }

  getBoolean(key: string): boolean | undefined {
    const value = this.values.get(key)
    return typeof value === 'boolean' ? value : undefined
  }

  getBuffer(key: string): ArrayBuffer | undefined {
    const value = this.values.get(key)
    return value instanceof ArrayBuffer ? value.slice(0) : undefined
  }

  contains(key: string): boolean {
    return this.values.has(key)
  }

  remove(key: string): boolean {
    const removed = this.values.delete(key)
    if (removed) {
      this.disk.delete(key)
      this.notify(key)
    }
    return removed
  }

  getAllKeys(): string[] {
    return [...this.values.keys()]
  }

  clearAll(): void {
    const keys = this.getAllKeys()
    this.values.clear()
    this.disk.clear()
    keys.forEach((key) => this.notify(key))
  }

  encrypt(key: string): void {
    this.reKey(key)
  }

  decrypt(): void {
    this.reKey(undefined)
  }

  recrypt(key: string | undefined): void {
    this.reKey(key)
  }

  private reKey(nextKey: string | undefined): void {
    const nextVersion = nextKey == null ? 0 : this.keyVersion + 1
    const nextFingerprint = nextKey ?? 'plain'
    const nextDisk = new Map<string, FakeDiskRecord>()

    for (const [key, value] of this.values) {
      nextDisk.set(key, {
        value: cloneValue(value),
        keyVersion: nextVersion,
        keyFingerprint: nextFingerprint,
      })
    }

    this.disk.clear()
    nextDisk.forEach((record, key) => this.disk.set(key, record))
    this.cryptKey = nextKey
    this.keyVersion = nextVersion
  }

  trim(): void {}
  checkContentChanged(): void {}
  dispose(): void {}
  equals(): boolean {
    return false
  }

  addOnValueChangedListener(listener: (key: string) => void) {
    this.listeners.add(listener)
    return {
      remove: () => {
        this.listeners.delete(listener)
      },
    }
  }

  importAllFrom(): number {
    return 0
  }
}

function createBackendFactory(
  disk: Map<string, FakeDiskRecord>
): (configuration: Configuration) => MMKV {
  return (configuration) =>
    new FakeEncryptedMMKV(configuration, disk) as unknown as MMKV
}

function readExpectedValue(
  storage: MMKV,
  key: string,
  expected: FakeValue
): unknown {
  if (typeof expected === 'string') {
    return storage.getString(key)
  }
  if (typeof expected === 'number') {
    return storage.getNumber(key)
  }
  if (typeof expected === 'boolean') {
    return storage.getBoolean(key)
  }
  const buffer = storage.getBuffer(key)
  return buffer == null ? undefined : new TextDecoder().decode(buffer)
}

function expectExpectedValue(
  storage: MMKV,
  key: string,
  expected: FakeValue
): void {
  if (expected instanceof ArrayBuffer) {
    const actual = storage.getBuffer(key)
    expect(actual).toBeInstanceOf(ArrayBuffer)
    expect(new TextDecoder().decode(actual as ArrayBuffer)).toBe(
      new TextDecoder().decode(expected)
    )
    return
  }
  expect(readExpectedValue(storage, key, expected)).toStrictEqual(expected)
}

function percentile(samples: number[], percentileValue: number): number {
  const sorted = [...samples].sort((left, right) => left - right)
  const index = Math.min(
    sorted.length - 1,
    Math.ceil((percentileValue / 100) * sorted.length) - 1
  )
  return sorted[index] ?? Number.POSITIVE_INFINITY
}

test('rotates every existing key to the new key and survives a restart', () => {
  const registry = createMMKVRegistry()
  const disk = new Map<string, FakeDiskRecord>()
  const oldKey = '0123456789abcdef'
  const newKey = 'fedcba9876543210'
  const configurationId = 'key-rotation-preservation'

  const oldPage = registry.open(
    { id: configurationId, encryptionKey: oldKey },
    { createBackend: createBackendFactory(disk) }
  )

  const expected = new Map<string, FakeValue>([
    ['settings.appName', 'MMKV Settings'],
    ['settings.revision', 42],
    ['settings.enabled', true],
    [
      'settings.deviceToken',
      new TextEncoder().encode('device-token-bytes').buffer,
    ],
    ['settings.nested.json', '{"theme":"dark","fontSize":16}'],
  ])

  expected.forEach((value, key) => {
    oldPage.set(key, value)
  })

  const newPage = registry.open(
    { id: configurationId, encryptionKey: newKey },
    { createBackend: createBackendFactory(disk) }
  )

  expect(newPage).toBe(oldPage)

  const inspection = registry.inspect()[0]
  expect(inspection).toBeDefined()
  expect(inspection?.keyVersion).toBe(2)
  expect(inspection?.encrypted).toBe(true)
  expect(inspection?.missingOnDisk).toEqual([])

  expected.forEach((value, key) => {
    expectExpectedValue(newPage, key, value)
  })

  const staleOldPage = registry.open(
    { id: configurationId, encryptionKey: oldKey },
    { createBackend: createBackendFactory(disk) }
  )
  expect(staleOldPage).toBe(oldPage)

  const identityKey = inspection?.identity.identityKey ?? ''
  const staleRecords = registry
    .getOperationLog(identityKey)
    .filter((record) => record.operation === 'key-config-stale')
  expect(staleRecords).toHaveLength(1)
  expect(staleRecords[0]?.keyVersion).toBe(2)

  staleOldPage.set('settings.written-by-stale-page', 'aligned-to-new-key')
  expect(staleOldPage.getString('settings.written-by-stale-page')).toBe(
    'aligned-to-new-key'
  )

  const postRotationRead = registry
    .getOperationLog(identityKey)
    .filter((record) => record.operation === 'getString')
    .at(-1)
  expect(postRotationRead?.keyVersion).toBe(2)
  expect(postRotationRead?.storageIdentity).toBe(identityKey)
  expect(postRotationRead?.instanceId).toBe(configurationId)
  expect(postRotationRead?.keyFingerprint).not.toContain(oldKey)

  const nextDayBackend = new FakeEncryptedMMKV(
    { id: configurationId, encryptionKey: newKey },
    disk
  ) as unknown as MMKV

  expected.forEach((value, key) => {
    expectExpectedValue(nextDayBackend, key, value)
  })
  expect(nextDayBackend.getString('settings.written-by-stale-page')).toBe(
    'aligned-to-new-key'
  )

  expect(
    () =>
      new FakeEncryptedMMKV(
        { id: configurationId, encryptionKey: oldKey },
        disk
      )
  ).toThrow(/key version mismatch/)
})

test('runs 500 mixed read/write rounds across two page opens without losing values', () => {
  const registry = createMMKVRegistry()
  const disk = new Map<string, FakeDiskRecord>()
  const storeId = 'two-page-soak-500'
  const keyMaterial = '0123456789abcdef'
  const pageA = registry.open(
    { id: storeId, encryptionKey: keyMaterial },
    { createBackend: createBackendFactory(disk) }
  )
  const pageB = registry.open(
    { id: storeId, encryptionKey: keyMaterial },
    { createBackend: createBackendFactory(disk) }
  )

  expect(pageA).toBe(pageB)

  const keys = Array.from({ length: 32 }, (_, index) => `soak.key.${index}`)
  const expected = new Map<string, FakeValue>()
  let seed = 0x9e3779b9
  const random = (): number => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 0x100000000
  }

  for (let round = 1; round <= 500; round += 1) {
    const key = keys[Math.floor(random() * keys.length)] as string
    const action = random()

    if (action < 0.68) {
      const value: FakeValue = random() < 0.5 ? round : `round-${round}-${key}`
      const writer = random() < 0.5 ? pageA : pageB
      writer.set(key, value)
      expected.set(key, value)

      const reader = writer === pageA ? pageB : pageA
      expectExpectedValue(reader, key, value)
    } else if (action < 0.84) {
      const removed = pageA.remove(key)
      if (expected.has(key)) {
        expect(removed).toBe(true)
        expected.delete(key)
      }
      expect(pageB.contains(key)).toBe(expected.has(key))
      if (!expected.has(key)) {
        expect(pageA.getString(key)).toBeUndefined()
      }
    } else if (expected.size > 0) {
      const existingKeys = [...expected.keys()]
      const existingKey = existingKeys[
        Math.floor(random() * existingKeys.length)
      ] as string
      expectExpectedValue(
        pageB,
        existingKey,
        expected.get(existingKey) as FakeValue
      )
    }
  }

  const inspection = registry.inspect()[0]
  expect(inspection?.missingOnDisk).toEqual([])
  expect(inspection?.extraOnDisk).toEqual([])

  expected.forEach((value, key) => {
    expectExpectedValue(pageA, key, value)
    expectExpectedValue(pageB, key, value)
  })

  const nextDay = new FakeEncryptedMMKV(
    { id: storeId, encryptionKey: keyMaterial },
    disk
  ) as unknown as MMKV
  expected.forEach((value, key) => {
    expectExpectedValue(nextDay, key, value)
  })
})

test('keeps coordination read/write and open latencies inside the budgets', () => {
  const registry = createMMKVRegistry()
  const disk = new Map<string, FakeDiskRecord>()
  const storage = registry.open(
    { id: 'latency-budget', encryptionKey: '0123456789abcdef' },
    { createBackend: createBackendFactory(disk) }
  )

  for (let index = 0; index < 1000; index += 1) {
    storage.set('latency-key', index)
    storage.getNumber('latency-key')
  }

  const writeSamples: number[] = []
  const readSamples: number[] = []
  for (let index = 0; index < 3000; index += 1) {
    let started = process.hrtime.bigint()
    storage.set('latency-key', index)
    writeSamples.push(Number(process.hrtime.bigint() - started) / 1_000_000)

    started = process.hrtime.bigint()
    storage.getNumber('latency-key')
    readSamples.push(Number(process.hrtime.bigint() - started) / 1_000_000)
  }

  const openSamples: number[] = []
  for (let index = 0; index < 200; index += 1) {
    const isolatedRegistry = createMMKVRegistry()
    const started = process.hrtime.bigint()
    isolatedRegistry.open(
      { id: `open-latency-${index}` },
      { createBackend: createBackendFactory(new Map()) }
    )
    openSamples.push(Number(process.hrtime.bigint() - started) / 1_000_000)
  }

  const writeP95 = percentile(writeSamples, 95)
  const readP95 = percentile(readSamples, 95)
  const openP95 = percentile(openSamples, 95)

  console.log(
    `latency budgets: write p95=${writeP95.toFixed(4)}ms, ` +
      `read p95=${readP95.toFixed(4)}ms, open p95=${openP95.toFixed(4)}ms`
  )

  expect(writeP95).toBeLessThan(3)
  expect(readP95).toBeLessThan(3)
  expect(openP95).toBeLessThan(80)
})
