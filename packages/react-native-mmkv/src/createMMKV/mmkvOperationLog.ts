export type MMKVOperationOutcome = 'ok' | 'missing' | 'error'

export interface MMKVOperationRecord {
  readonly sequence: number
  readonly recordedAt: number
  readonly durationMicroseconds: number
  readonly storageIdentity: string
  readonly instanceId: string
  readonly handleId: string
  readonly keyVersion: number
  readonly keyFingerprint: string
  readonly operation: string
  readonly logicalKey?: string
  readonly valueType?: string
  readonly outcome: MMKVOperationOutcome
  readonly message?: string
}

type MMKVOperationRecordInput = Omit<
  MMKVOperationRecord,
  'sequence' | 'recordedAt'
> & {
  recordedAt?: number
}

const MAX_RECORDS_PER_STORAGE = 2048
const operationLogs = new Map<string, MMKVOperationRecord[]>()
let operationSequence = 0

export function recordMMKVOperation(
  record: MMKVOperationRecordInput
): MMKVOperationRecord {
  operationSequence += 1
  const fullRecord: MMKVOperationRecord = {
    ...record,
    sequence: operationSequence,
    recordedAt: record.recordedAt ?? Date.now(),
  }

  const records = operationLogs.get(record.storageIdentity) ?? []
  records.push(fullRecord)
  if (records.length > MAX_RECORDS_PER_STORAGE) {
    records.splice(0, 256)
  }
  operationLogs.set(record.storageIdentity, records)
  return fullRecord
}

export function getMMKVOperationLog(
  storageIdentity?: string
): MMKVOperationRecord[] {
  if (storageIdentity != null) {
    return [...(operationLogs.get(storageIdentity) ?? [])]
  }
  return [...operationLogs.values()].flat()
}

export function clearMMKVOperationLog(storageIdentity?: string): void {
  if (storageIdentity == null) {
    operationLogs.clear()
    return
  }
  operationLogs.delete(storageIdentity)
}
