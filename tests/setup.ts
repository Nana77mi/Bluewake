import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  DafeiyuPaths,
  DafeiyuStore,
  createInMemoryDomain,
  type StorageDomainHandle,
} from '../src/host/storage.js'

export interface TempDshHome {
  dshHome: string
  cleanup: () => Promise<void>
}

export interface TestStoreContext {
  dshHome: string
  paths: DafeiyuPaths
  domain: StorageDomainHandle
  store: DafeiyuStore
  cleanup: () => Promise<void>
}

/** Create an isolated temporary `$DSH_HOME` directory for host tests. */
export async function createTempDshHome(prefix = 'dsh-dafeiyu-test-'): Promise<TempDshHome> {
  const dshHome = await fs.mkdtemp(path.join(os.tmpdir(), prefix))
  return {
    dshHome,
    cleanup: async () => {
      await fs.rm(dshHome, { recursive: true, force: true })
    },
  }
}

/** Create an initialized `DafeiyuStore` backed by an in-memory domain and temp filesystem layout. */
export async function createTestStore(opts?: { dshHome?: string }): Promise<TestStoreContext> {
  const ownsTempDir = !opts?.dshHome
  const temp = opts?.dshHome ? null : await createTempDshHome()
  const dshHome = opts?.dshHome ?? temp!.dshHome
  const paths = new DafeiyuPaths(dshHome)
  await paths.ensureLayout()
  const domain = createInMemoryDomain()
  const store = new DafeiyuStore(domain, paths)

  return {
    dshHome,
    paths,
    domain,
    store,
    cleanup: async () => {
      await domain.close()
      if (ownsTempDir && temp) {
        await temp.cleanup()
      }
    },
  }
}
