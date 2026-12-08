/* eslint-disable no-bitwise */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createMMKVRegistry } from '../src/createMMKV/mmkvRegistry'
import { createMockMMKV } from '../src/createMMKV/createMockMMKV'

const oldKey = '0123456789abcdef'
const newKey = 'fedcba9876543210'
const rounds = 500
const samples = 10_000

function percentile(values: number[], percentileValue: number): number {
  const sorted = [...values].sort((left, right) => left - right)
  const index = Math.min(
    sorted.length - 1,
    Math.ceil((percentileValue / 100) * sorted.length) - 1
  )
  return sorted[index] ?? Number.POSITIVE_INFINITY
}

function summarize(values: number[]) {
  return {
    meanMs: values.reduce((sum, value) => sum + value, 0) / values.length,
    p50Ms: percentile(values, 50),
    p95Ms: percentile(values, 95),
    p99Ms: percentile(values, 99),
    maxMs: Math.max(...values),
  }
}

const registry = createMMKVRegistry()
const configuration = {
  id: 'key-rotation-benchmark',
  encryptionKey: oldKey,
}
const pageA = registry.open(configuration, {
  createBackend: createMockMMKV as never,
})
const pageB = registry.open(
  { ...configuration },
  { createBackend: createMockMMKV as never }
)

for (let index = 0; index < 64; index += 1) {
  pageA.set(`initial.key.${index}`, `initial-value-${index}`)
}

const rotationStarted = performance.now()
pageA.encrypt(newKey)
const rotationMs = performance.now() - rotationStarted

const expected = new Map<string, string | number>()
let seed = 0x12345678
const random = (): number => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
  return seed / 0x100000000
}
const soakKeys = Array.from({ length: 32 }, (_, index) => `soak.key.${index}`)
let mismatches = 0

for (let round = 1; round <= rounds; round += 1) {
  const key = soakKeys[Math.floor(random() * soakKeys.length)] as string
  const action = random()

  if (action < 0.7) {
    const value: string | number = random() < 0.5 ? round : `round-${round}`
    const writer = random() < 0.5 ? pageA : pageB
    writer.set(key, value)
    expected.set(key, value)

    const reader = writer === pageA ? pageB : pageA
    const actual =
      typeof value === 'number' ? reader.getNumber(key) : reader.getString(key)
    if (actual !== value) {
      mismatches += 1
    }
  } else if (action < 0.85) {
    pageA.remove(key)
    expected.delete(key)
    if (pageB.contains(key)) {
      mismatches += 1
    }
  } else if (expected.size > 0) {
    const existingKeys = [...expected.keys()]
    const existingKey = existingKeys[
      Math.floor(random() * existingKeys.length)
    ] as string
    const expectedValue = expected.get(existingKey) as string | number
    const actual =
      typeof expectedValue === 'number'
        ? pageB.getNumber(existingKey)
        : pageB.getString(existingKey)
    if (actual !== expectedValue) {
      mismatches += 1
    }
  }
}

for (const [key, value] of expected) {
  const actual =
    typeof value === 'number' ? pageA.getNumber(key) : pageA.getString(key)
  if (actual !== value) {
    mismatches += 1
  }
}

for (let index = 0; index < 2000; index += 1) {
  pageA.set('latency-key', index)
  pageA.getNumber('latency-key')
}

const writeLatencies: number[] = []
const readLatencies: number[] = []
for (let index = 0; index < samples; index += 1) {
  let started = performance.now()
  pageA.set('latency-key', index)
  writeLatencies.push(performance.now() - started)

  started = performance.now()
  pageA.getNumber('latency-key')
  readLatencies.push(performance.now() - started)
}

const openLatencies: number[] = []
for (let index = 0; index < 500; index += 1) {
  const isolatedRegistry = createMMKVRegistry()
  const started = performance.now()
  isolatedRegistry.open(
    { id: `open-benchmark-${index}` },
    { createBackend: createMockMMKV as never }
  )
  openLatencies.push(performance.now() - started)
}

const report = {
  generatedAt: new Date().toISOString(),
  rounds,
  mismatches,
  rotatedInitialKeys: 64,
  rotationMs,
  write: summarize(writeLatencies),
  read: summarize(readLatencies),
  open: summarize(openLatencies),
  budgets: {
    readWriteP95MaxMs: 3,
    readWriteHardRejectP95Ms: 4,
    openTargetP95Ms: 80,
    openConcessionP95Ms: 120,
  },
  passed:
    mismatches === 0 &&
    percentile(writeLatencies, 95) < 3 &&
    percentile(readLatencies, 95) < 3 &&
    percentile(openLatencies, 95) < 80,
}

const scriptPath = fileURLToPath(import.meta.url)
const repositoryRoot = join(dirname(scriptPath), '../../..')
const artifactDirectory = join(repositoryRoot, 'artifacts')
mkdirSync(artifactDirectory, { recursive: true })
writeFileSync(
  join(artifactDirectory, 'key-rotation-benchmark.json'),
  `${JSON.stringify(report, null, 2)}\n`
)

console.log(JSON.stringify(report, null, 2))
if (!report.passed) {
  process.exitCode = 1
}
