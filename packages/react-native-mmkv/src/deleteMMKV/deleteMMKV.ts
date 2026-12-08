import { getMMKVFactory } from '../getMMKVFactory'
import { isTest } from '../isTest'
import { mmkvRegistry } from '../createMMKV/mmkvRegistry'

export function deleteMMKV(id: string): boolean {
  if (isTest()) {
    mmkvRegistry.deleteStorageById(id)
    return true
  }

  const factory = getMMKVFactory()
  const wasDeleted = factory.deleteMMKV(id)
  if (wasDeleted) {
    mmkvRegistry.deleteStorageById(id)
  }
  return wasDeleted
}
