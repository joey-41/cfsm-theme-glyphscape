// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { isServerOnline, serverToNode } from '@/lib/cfsmAdapter'
import {
  NEZHA_OFFLINE_AFTER_MS,
  cycleName,
  groupIndex,
  mapNezhaFrame,
  mapNezhaServer,
  nezhaLanguage,
  nezhaSettingToSiteConfig,
  parsePublicNote,
  splitCpu,
} from './adapter'
import { mapNezhaMetrics, mapNezhaServices, periodForHours } from './history'
import type { NezhaServer } from './types'

const GB = 1024 ** 3
const NOTE = JSON.stringify({
  billingDataMod: {
    startDate: '2026-01-01T00:00:00+08:00',
    endDate: '2027-01-01T00:00:00+08:00',
    autoRenewal: '1',
    cycle: 'Year',
    amount: '$36',
  },
  planDataMod: { trafficVol: '2TB', trafficType: '2' },
})

const active = '2026-12-22T22:38:25.804635644+08:00'
const activeMs = Date.parse(active)

function server(extra: Partial<NezhaServer> = {}): NezhaServer {
  return {
    id: 1,
    name: 'osaka',
    display_index: 100,
    country_code: 'jp',
    last_active: active,
    host: {
      platform: 'debian',
      platform_version: '12',
      cpu: ['Intel Xeon 2 Virtual Core', 'Intel Xeon 2 Virtual Core'],
      gpu: ['NVIDIA T4'],
      mem_total: 2 * GB,
      swap_total: 512 * 1024 * 1024,
      disk_total: 40 * GB,
      arch: 'x86_64',
      virtualization: 'kvm',
      boot_time: 1_700_000_000,
      version: '1.2.3',
    },
    state: {
      cpu: 12.5,
      mem_used: 1 * GB,
      swap_used: 256 * 1024 * 1024,
      disk_used: 10 * GB,
      net_in_transfer: 1000,
      net_out_transfer: 2000,
      net_in_speed: 300,
      net_out_speed: 400,
      uptime: 3600,
      load_1: 0.5,
      load_5: 0.4,
      load_15: 0.3,
      tcp_conn_count: 10,
      udp_conn_count: 3,
      process_count: 42,
    },
    ...extra,
  }
}

afterEach(() => {
  delete (window as unknown as { GlyphscapeConfig?: unknown }).GlyphscapeConfig
})

describe('Nezha public_note billing', () => {
  it('parses amount, currency, cycle, renewal and expiry', () => {
    expect(parsePublicNote(NOTE)).toEqual({
      price: '36',
      currency: '$',
      billing_cycle: 'yearly',
      auto_renewal: '1',
      expire_date: '2027-01-01',
    })
  })

  it('treats free plans as priced free and ignores malformed notes', () => {
    expect(parsePublicNote(JSON.stringify({ billingDataMod: { amount: '0' } })).price).toBe('-1')
    expect(parsePublicNote(JSON.stringify({ billingDataMod: { amount: '¥99.5', cycle: '月' } }))).toMatchObject({
      price: '99.5',
      currency: '¥',
      billing_cycle: 'monthly',
    })
    expect(parsePublicNote('plain text')).toMatchObject({ price: '', currency: '$', billing_cycle: '', expire_date: '' })
    expect(parsePublicNote('{bad')).toMatchObject({ price: '' })
    expect(parsePublicNote(JSON.stringify({ billingDataMod: { amount: '36', cycle: '三年', endDate: '0000-00-00' } }))).toMatchObject({
      price: '36',
      currency: '$',
      billing_cycle: 'triennial',
      expire_date: '',
    })
  })

  it('maps billing cycle names and month counts', () => {
    expect(cycleName('Month')).toBe('monthly')
    expect(cycleName('半年')).toBe('semiannual')
    expect(cycleName('2y')).toBe('biennial')
    expect(cycleName('18 个月')).toBe('18m')
    expect(cycleName('unknown')).toBe('')
  })
})

describe('Nezha server mapping', () => {
  it('maps host and state into the CFSM server shape and node values', () => {
    const groups = groupIndex([{ group: { id: 2, name: 'Asia' }, servers: [1] }])
    const mapped = mapNezhaServer(server(), { groups, now: activeMs + 1000 })
    expect(mapped).toMatchObject({
      id: '1',
      name: 'osaka',
      server_group: 'Asia',
      sort_order: -100,
      cpu: 12.5,
      load_avg: '0.5 0.4 0.3',
      net_in_speed: 300,
      net_out_speed: 400,
      net_rx: 1000,
      net_tx: 2000,
      tcp_conn: 10,
      udp_conn: 3,
      processes: 42,
      ram_total: 2048,
      swap_total: 512,
      disk_total: 40960,
      cpu_cores: 4,
      cpu_info: 'Intel Xeon',
      os: 'Debian 12',
      arch: 'x86_64',
      region: 'JP',
      boot_time: '1700000000',
      agent_version: '1.2.3',
    })
    expect(mapped.ping_ct).toBe(false)
    expect(mapped.sysConfig?.show_tf).toBe(false)

    const node = serverToNode(mapped, null, 'Nezha')
    expect(node.metrics).toMatchObject({
      cpu: 12.5,
      mem_total: 2 * GB,
      mem_used: 1 * GB,
      disk_used: 10 * GB,
      tcp: 10,
      procs: 42,
    })
    expect(node.gpuItems).toEqual([{ id: '0', name: 'NVIDIA T4', info: null }])
    expect(node.online).toBe(true)
  })

  it('treats a server silent for over 30 s as offline, using the frame clock', () => {
    const now = activeMs + 5000
    const fresh = mapNezhaServer(server(), { groups: new Map(), now: activeMs + NEZHA_OFFLINE_AFTER_MS })
    const stale = mapNezhaServer(server(), { groups: new Map(), now: activeMs + NEZHA_OFFLINE_AFTER_MS + 1 })
    expect(fresh._online).toBe(true)
    expect(stale._online).toBe(false)
    expect(isServerOnline(stale)).toBe(false)
    const pending = mapNezhaServer(server({ last_active: '0001-01-01T00:00:00Z', state: undefined, host: undefined }), {
      groups: new Map(),
      now,
    })
    expect(pending._online).toBe(false)
    expect(pending.last_updated).toBe(0)
  })

  it('applies billing fields from public_note and survives a frame without it', () => {
    const notes = new Map<number, string>()
    const first = mapNezhaFrame(
      { now: activeMs + 1000, servers: [server({ public_note: NOTE }), server({ id: 2, name: 'jp-1' })] },
      new Map(),
      notes,
    )
    expect(first[0]).toMatchObject({ price: '36', currency: '$', billing_cycle: 'yearly', expire_date: '2027-01-01' })
    expect(first[1].price).toBe('')
    const node = serverToNode(first[0])
    expect(node).toMatchObject({ price: 36, priced: true, currency: 'USD', billing_cycle: 'yearly', expires_at: '2027-01-01' })

    // Nezha only sends public_note on the first frame of a connection.
    const second = mapNezhaFrame({ now: activeMs + 2000, servers: [server(), server({ id: 2, name: 'jp-1' })] }, new Map(), notes)
    expect(second[0]).toMatchObject({ price: '36', currency: '$', billing_cycle: 'yearly' })
    expect(second[1].price).toBe('')
  })

  it('splits the agent CPU label into model and cores', () => {
    expect(splitCpu('AMD EPYC 7551 32-Core Processor 2 Virtual Core')).toEqual(['AMD EPYC 7551 32-Core Processor', 2])
    expect(splitCpu('unknown')).toEqual(['unknown', 0])
  })

  it('keeps the explicit online flag over the CFSM fallback window', () => {
    const recent = new Date().toISOString()
    const last = Date.parse(recent)
    const mapped = mapNezhaServer(server({ last_active: recent }), {
      groups: new Map(),
      now: last + NEZHA_OFFLINE_AFTER_MS + 10,
    })
    expect(mapped.last_updated).toBe(last)
    expect(mapped._online).toBe(false)
    // The fallback five-minute window would still call it online; the explicit flag wins.
    expect(Date.now() - mapped.last_updated < 5 * 60_000).toBe(true)
    expect(isServerOnline(mapped)).toBe(false)
  })
})

describe('Nezha site config', () => {
  it('maps dashboard language codes and runtime config.js options', () => {
    expect(nezhaLanguage('zh_CN')).toBe('zh')
    expect(nezhaLanguage('zh-TW')).toBe('zh-TW')
    expect(nezhaLanguage('en_US')).toBe('en')
    ;(window as unknown as { GlyphscapeConfig?: unknown }).GlyphscapeConfig = {
      site_title: 'My Lab',
      scene: 'wraith',
      theme_options: { show_globe: false },
    }
    const site = nezhaSettingToSiteConfig({
      config: { site_name: 'Nezha Monitor', language: 'zh_CN' },
      tsdb_enabled: false,
    })
    expect(site).toMatchObject({
      site_title: 'My Lab',
      default_language: 'zh',
      is_public: true,
      authorization: false,
      turnstile_enabled: false,
      tsdb_enabled: false,
    })
    expect(site.theme_options).toMatchObject({ scene: 'wraith', show_globe: false })
    delete (window as unknown as { GlyphscapeConfig?: unknown }).GlyphscapeConfig
    expect(nezhaSettingToSiteConfig(null)).toMatchObject({ site_title: 'Nezha', tsdb_enabled: false })
  })
})

describe('Nezha history mapping', () => {
  const base = Date.UTC(2026, 11, 22, 10, 0, 0)

  it('picks the API period from the requested range', () => {
    expect(periodForHours(6, false)).toBe('1d')
    expect(periodForHours(36, false)).toBe('1d')
    expect(periodForHours(36, true)).toBe('7d')
    expect(periodForHours(200, true)).toBe('30d')
  })

  it('maps service monitors to latency lines and treats zero delay as a timeout', () => {
    const history = mapNezhaServices(
      [
        {
          monitor_id: 7,
          monitor_name: 'HTTP',
          created_at: [base - 3 * 3600_000, base - 1800_000, base - 1700_000, base - 1600_000],
          avg_delay: [99, 12, 0, 30],
        },
      ],
      1,
    )
    expect(history.probes).toEqual({ '7': 'HTTP' })
    // Only points in the last hour are kept.
    expect(history.ping).toEqual([
      { task_id: 7, ts: Math.floor((base - 1800_000) / 1000), latency: 12 },
      { task_id: 7, ts: Math.floor((base - 1700_000) / 1000), latency: null, loss: 100 },
      { task_id: 7, ts: Math.floor((base - 1600_000) / 1000), latency: 30 },
    ])
    expect(history.loss).toEqual({ '7': (1 / 3) * 100 })
    expect(history.step).toBe(100)
    expect(history.metrics).toEqual([])
    expect(history.rows).toEqual([])
  })

  it('joins per-metric TSDB series into metric rows and drops points outside the range', () => {
    const points = (values: [number, number][]) => values.map(([ts, value]) => ({ ts: ts * 1000, value }))
    const t = Math.floor(base / 1000)
    const rows = mapNezhaMetrics(
      [
        { metric: 'cpu', points: points([[t - 7200, 50], [t - 60, 12], [t, 20]]) },
        { metric: 'memory', points: points([[t - 60, 1 * GB], [t, 2 * GB]]) },
        { metric: 'net_in_speed', points: points([[t - 60, 100], [t, 200]]) },
        { metric: 'process_count', points: points([[t - 60, 40], [t, 41]]) },
      ],
      1,
    )
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({ ts: t - 60, cpu: 12, mem_used: 1 * GB, net_rx: 100, procs: 40 })
    expect(rows[1]).toMatchObject({ ts: t, cpu: 20, mem_used: 2 * GB, net_rx: 200, procs: 41 })
  })
})
