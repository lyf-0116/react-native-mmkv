import { useRef } from 'react'
import type { MMKV } from '../specs/MMKV.nitro'
import type { Configuration } from '../specs/MMKVFactory.nitro'
import { getDefaultMMKVInstance } from '../createMMKV/getDefaultMMKVInstance'
import { createMMKV } from '../createMMKV/createMMKV'
import {
  keyDescriptorsEqual,
  resolveKeyDescriptor,
} from '../createMMKV/mmkvIdentity'

function isConfigurationEqual(
  left?: Configuration,
  right?: Configuration
): boolean {
  if (left == null || right == null) return left == null && right == null

  return (
    left.encryptionKey === right.encryptionKey &&
    left.encryptionType === right.encryptionType &&
    left.id === right.id &&
    left.path === right.path &&
    left.mode === right.mode &&
    left.readOnly === right.readOnly &&
    left.compareBeforeSet === right.compareBeforeSet &&
    left.recoveryStrategy === right.recoveryStrategy
  )
}

/**
 * Use the default, shared MMKV instance.
 */
export function useMMKV(): MMKV
/**
 * Use a custom MMKV instance with the given configuration.
 * @param configuration The configuration to initialize the MMKV instance with. Does not have to be memoized.
 */
export function useMMKV(configuration: Configuration): MMKV
export function useMMKV(configuration?: Configuration): MMKV {
  const instance = useRef<MMKV>(undefined)
  const lastConfiguration = useRef<Configuration>(undefined)

  if (configuration == null) return getDefaultMMKVInstance()

  if (
    instance.current == null ||
    !isConfigurationEqual(lastConfiguration.current, configuration)
  ) {
    const previousConfiguration = lastConfiguration.current
    const currentInstance = instance.current
    const sameStorageIdentity =
      previousConfiguration != null &&
      previousConfiguration.id === configuration.id &&
      previousConfiguration.path === configuration.path
    const keyDescriptorChanged =
      previousConfiguration != null &&
      !keyDescriptorsEqual(
        resolveKeyDescriptor(previousConfiguration),
        resolveKeyDescriptor(configuration)
      )

    if (
      sameStorageIdentity &&
      keyDescriptorChanged &&
      currentInstance != null
    ) {
      const nextKey = resolveKeyDescriptor(configuration)
      if (!nextKey.hasKey) {
        currentInstance.decrypt()
      } else if (nextKey.encryptionKey != null) {
        currentInstance.encrypt(nextKey.encryptionKey, nextKey.encryptionType)
      }
      instance.current = currentInstance
    } else {
      instance.current = createMMKV(configuration)
    }

    lastConfiguration.current = configuration
  }

  return instance.current
}
