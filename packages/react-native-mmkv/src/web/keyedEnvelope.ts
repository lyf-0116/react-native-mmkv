/* eslint-disable no-bitwise */
import type { EncryptionType } from '../specs/MMKVFactory.nitro'
import { createTextDecoder } from './createTextDecoder'
import { createTextEncoder } from './createTextEncoder'

export type WebValueKind = 'string' | 'number' | 'boolean' | 'buffer'

export interface WebKeyMaterial {
  readonly encryptionKey?: string
  readonly encryptionType: EncryptionType
  readonly keyFingerprint: string
}

export interface WebEnvelope {
  readonly format: 'react-native-mmkv-web-envelope'
  readonly version: 1
  readonly encrypted: boolean
  readonly encryptionType?: EncryptionType
  readonly keyFingerprint: string
  readonly kind: WebValueKind
  readonly checksum: string
  readonly iv?: string
  readonly data: string
}

export interface DecodedWebValue {
  readonly kind: WebValueKind | 'legacy'
  readonly value: string | number | boolean | ArrayBuffer
}

const textEncoder = createTextEncoder()
const textDecoder = createTextDecoder()

function fnv1aBytes(bytes: Uint8Array): string {
  let hash = 0x811c9dc5
  for (let index = 0; index < bytes.length; index += 1) {
    hash = Math.imul(hash ^ (bytes[index] ?? 0), 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunkSize = 0x8000
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const chunk = bytes.subarray(offset, offset + chunkSize)
    for (let index = 0; index < chunk.length; index += 1) {
      binary += String.fromCharCode(chunk[index] ?? 0)
    }
  }
  return btoa(binary)
}

export function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index)
  }
  return bytes
}

function createIv(): Uint8Array {
  const iv = new Uint8Array(12)
  const cryptoObject = globalThis.crypto
  if (cryptoObject?.getRandomValues != null) {
    cryptoObject.getRandomValues(iv)
  } else {
    for (let index = 0; index < iv.length; index += 1) {
      iv[index] = Math.floor(Math.random() * 256)
    }
  }
  return iv
}

function deriveStreamSeed(key: string, iv: Uint8Array): number {
  const keyBytes = textEncoder.encode(key)
  let hash = 0x811c9dc5
  for (const byte of keyBytes) {
    hash = Math.imul(hash ^ byte, 0x01000193)
  }
  for (const byte of iv) {
    hash = Math.imul(hash ^ byte, 0x01000193)
  }
  return hash >>> 0 || 1
}

function keyedStream(
  bytes: Uint8Array,
  key: string,
  iv: Uint8Array
): Uint8Array {
  let state = deriveStreamSeed(key, iv)
  const output = new Uint8Array(bytes.length)
  for (let index = 0; index < bytes.length; index += 1) {
    state ^= state << 13
    state >>>= 0
    state ^= state >>> 17
    state ^= state << 5
    state >>>= 0
    output[index] = (bytes[index] ?? 0) ^ (state & 0xff)
  }
  return output
}

function valueToBytes(value: boolean | string | number | ArrayBuffer): {
  kind: WebValueKind
  bytes: Uint8Array
} {
  if (value instanceof ArrayBuffer) {
    return { kind: 'buffer', bytes: new Uint8Array(value) }
  }
  if (typeof value === 'string') {
    return { kind: 'string', bytes: textEncoder.encode(value) }
  }
  if (typeof value === 'number') {
    return { kind: 'number', bytes: textEncoder.encode(String(value)) }
  }
  return {
    kind: 'boolean',
    bytes: textEncoder.encode(value ? 'true' : 'false'),
  }
}

function bytesToValue(
  kind: WebValueKind,
  bytes: Uint8Array
): string | number | boolean | ArrayBuffer {
  const text = textDecoder.decode(bytes)
  switch (kind) {
    case 'string':
      return text
    case 'number':
      return Number(text)
    case 'boolean':
      return text === 'true'
    case 'buffer':
      return bytes.buffer.slice(
        bytes.byteOffset,
        bytes.byteOffset + bytes.byteLength
      ) as ArrayBuffer
  }
}

export function encodeWebRecord(
  value: boolean | string | number | ArrayBuffer,
  keyMaterial: WebKeyMaterial
): string {
  const { kind, bytes } = valueToBytes(value)
  const checksum = fnv1aBytes(bytes)

  if (keyMaterial.encryptionKey == null) {
    const envelope: WebEnvelope = {
      format: 'react-native-mmkv-web-envelope',
      version: 1,
      encrypted: false,
      encryptionType: keyMaterial.encryptionType,
      keyFingerprint: keyMaterial.keyFingerprint,
      kind,
      checksum,
      data: bytesToBase64(bytes),
    }
    return JSON.stringify(envelope)
  }

  const iv = createIv()
  const cipherBytes = keyedStream(bytes, keyMaterial.encryptionKey, iv)
  const envelope: WebEnvelope = {
    format: 'react-native-mmkv-web-envelope',
    version: 1,
    encrypted: true,
    encryptionType: keyMaterial.encryptionType,
    keyFingerprint: keyMaterial.keyFingerprint,
    kind,
    checksum,
    iv: bytesToBase64(iv),
    data: bytesToBase64(cipherBytes),
  }
  return JSON.stringify(envelope)
}

export function isWebEnvelope(raw: string): boolean {
  return raw.startsWith('{"format":"react-native-mmkv-web-envelope"')
}

export function decodeWebRecord(
  raw: string,
  keyMaterial: WebKeyMaterial
): DecodedWebValue {
  if (!isWebEnvelope(raw)) {
    return { kind: 'legacy', value: raw }
  }

  const envelope = JSON.parse(raw) as WebEnvelope
  let plainBytes: Uint8Array

  if (!envelope.encrypted) {
    plainBytes = base64ToBytes(envelope.data)
  } else {
    if (keyMaterial.encryptionKey == null || envelope.iv == null) {
      throw new Error(
        `MMKV Web: encrypted record "${envelope.keyFingerprint}" cannot be read without its key`
      )
    }
    const cipherBytes = base64ToBytes(envelope.data)
    const iv = base64ToBytes(envelope.iv)
    plainBytes = keyedStream(cipherBytes, keyMaterial.encryptionKey, iv)
  }

  const checksum = fnv1aBytes(plainBytes)
  if (checksum !== envelope.checksum) {
    throw new Error(
      'MMKV Web: key version mismatch or corrupted envelope; refusing to return unverified data'
    )
  }

  return {
    kind: envelope.kind,
    value: bytesToValue(envelope.kind, plainBytes),
  }
}
