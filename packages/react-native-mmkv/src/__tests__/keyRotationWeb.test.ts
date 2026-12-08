import {
  createWebMMKVBackend,
  type WebStorageLike,
} from '../createMMKV/createMMKV.web'
import type { MMKV } from '../specs/MMKV.nitro'

class MemoryWebStorage implements WebStorageLike {
  private readonly items = new Map<string, string>()

  get length(): number {
    return this.items.size
  }

  key(index: number): string | null {
    return [...this.items.keys()][index] ?? null
  }

  getItem(key: string): string | null {
    return this.items.get(key) ?? null
  }

  setItem(key: string, value: string): void {
    this.items.set(key, value)
  }

  removeItem(key: string): void {
    this.items.delete(key)
  }

  entries(): Array<[string, string]> {
    return [...this.items.entries()]
  }
}

test('web preview rotates versioned envelopes and rereads after reopening', () => {
  const storage = new MemoryWebStorage()
  const oldKey = '0123456789abcdef'
  const newKey = 'fedcba9876543210'
  const storageId = 'web-key-rotation'
  const backend = createWebMMKVBackend(
    { id: storageId, encryptionKey: oldKey },
    storage
  )

  backend.set('name', 'Browser Settings')
  backend.set('revision', 19)
  backend.set('enabled', true)
  backend.set('bytes', new TextEncoder().encode('binary-value').buffer)

  const serialized = storage
    .entries()
    .map(([, value]) => value)
    .join('\n')
  expect(serialized).toContain('react-native-mmkv-web-envelope')
  expect(serialized).not.toContain('Browser Settings')
  expect(serialized).not.toContain(oldKey)

  backend.encrypt(newKey)

  expect(backend.getString('name')).toBe('Browser Settings')
  expect(backend.getNumber('revision')).toBe(19)
  expect(backend.getBoolean('enabled')).toBe(true)
  expect(
    new TextDecoder().decode(backend.getBuffer('bytes') as ArrayBuffer)
  ).toBe('binary-value')
  expect(backend.isEncrypted).toBe(true)

  const reopened = createWebMMKVBackend(
    { id: storageId, encryptionKey: newKey },
    storage
  )
  expect(reopened.getString('name')).toBe('Browser Settings')
  expect(reopened.getNumber('revision')).toBe(19)
  expect(reopened.getBoolean('enabled')).toBe(true)
  expect(
    new TextDecoder().decode(reopened.getBuffer('bytes') as ArrayBuffer)
  ).toBe('binary-value')

  const staleKeyBackend = createWebMMKVBackend(
    { id: storageId, encryptionKey: oldKey },
    storage
  )
  expect(() => staleKeyBackend.getString('name')).toThrow(
    /key version mismatch|without its key/
  )
})

test('web backend reads legacy plain localStorage values', () => {
  const storage = new MemoryWebStorage()
  storage.setItem('legacy-store\\legacy-key', 'legacy-value')

  const backend = createWebMMKVBackend({ id: 'legacy-store' }, storage) as MMKV
  expect(backend.getString('legacy-key')).toBe('legacy-value')
  expect(backend.contains('legacy-key')).toBe(true)
  expect(backend.getAllKeys()).toEqual(['legacy-key'])
})
