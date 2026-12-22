import type { SiteConfig } from '@/types/cfsm'
import { getApiBases } from '@/lib/cfsmConfig'
import { nezhaRequest } from './http'
import { nezhaSettingToSiteConfig } from './adapter'
import type { NezhaSetting } from './types'

export interface NezhaSiteConfigEntry {
  baseUrl: string
  config: SiteConfig | null
  error?: string
  status: number
}

let cachedPromise: Promise<NezhaSiteConfigEntry[]> | null = null
let cachedResult: NezhaSiteConfigEntry[] | null = null

export function resetNezhaSiteConfigCache() {
  cachedPromise = null
  cachedResult = null
}

/**
 * Fetches the Nezha dashboard settings (`/api/v1/setting`) once and turns them into the
 * theme's site config: site name, language, version and whether TSDB history is on.
 * Public theme options come from the `config.js` loaded with the page.
 */
export async function loadNezhaSiteConfigOnce(): Promise<NezhaSiteConfigEntry[]> {
  if (cachedResult) return cachedResult
  if (cachedPromise) return cachedPromise
  cachedPromise = (async () => {
    const baseUrl = getApiBases()[0] ?? ''
    const res = await nezhaRequest<NezhaSetting>('/api/v1/setting')
    if (res.error || !res.data) {
      cachedPromise = null
      return [{ baseUrl, config: null, error: res.error || 'load site config failed', status: res.status }]
    }
    const config = nezhaSettingToSiteConfig(res.data)
    const entry: NezhaSiteConfigEntry = { baseUrl, config, status: res.status }
    cachedResult = [entry]
    return cachedResult
  })()
  return cachedPromise
}
