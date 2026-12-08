import type { MMKV } from '../specs/MMKV.nitro'
import type { Configuration } from '../specs/MMKVFactory.nitro'
import { Platform } from 'react-native'
import { addMemoryWarningListener } from '../addMemoryWarningListener/addMemoryWarningListener'
import { addContentChangedListener } from '../addContentChangedListener/addContentChangedListener'
import { isTest } from '../isTest'
import { createMockMMKV } from './createMockMMKV'
import {
  getMMKVFactory,
  getMMKVBaseDirectory,
  getPlatformContext,
} from '../getMMKVFactory'
import { DEFAULT_MMKV_INSTANCE_ID } from './mmkvIdentity'
import { mmkvRegistry } from './mmkvRegistry'

const lifecycleListenersAttached = new WeakSet<MMKV>()

export function createMMKV(configuration?: Configuration): MMKV {
  if (isTest()) {
    // In a test environment, we mock the MMKV instance.
    return mmkvRegistry.open(
      configuration ?? { id: DEFAULT_MMKV_INSTANCE_ID },
      { createBackend: createMockMMKV }
    )
  }

  const factory = getMMKVFactory()

  // Pre-parse the config
  const config: Configuration = {
    ...(configuration ?? { id: factory.defaultMMKVInstanceId }),
  }

  if (Platform.OS === 'ios') {
    if (config.path == null) {
      // If the user set an App Group directory in Info.plist, let's use
      // the App Group as a MMKV path:
      const platformContext = getPlatformContext()
      const appGroupDirectory = platformContext.getAppGroupDirectory()
      if (appGroupDirectory != null) {
        config.path = appGroupDirectory
      }
    }
  }

  const mmkv = mmkvRegistry.open(config, {
    baseDirectory: getMMKVBaseDirectory(),
    createBackend: (resolvedConfig) => factory.createMMKV(resolvedConfig),
  })

  if (!lifecycleListenersAttached.has(mmkv)) {
    addMemoryWarningListener(mmkv)
    addContentChangedListener(mmkv)
    lifecycleListenersAttached.add(mmkv)
  }
  return mmkv
}
