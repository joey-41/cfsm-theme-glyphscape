import type { GpuItem, Server, SiteConfig } from '@/types/cfsm'
import type { NezhaFrame, NezhaGroup, NezhaServer, NezhaSetting } from './types'

const MB = 1024 * 1024

/** The Nezha dashboard treats a server silent for 30 s as offline (see its `server-metrics.ts`). */
export const NEZHA_OFFLINE_AFTER_MS = 30_000

const toMb = (bytes: unknown): number => {
  const n = Number(bytes ?? 0)
  return Number.isFinite(n) && n > 0 ? n / MB : 0
}

const clampPct = (v: unknown): number => {
  const n = Number(v ?? 0)
  return Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : 0
}

/** Platform ids Nezha agents report (gopsutil) as product names, matching CFSM's OS label. */
const PLATFORMS: Record<string, string> = {
  almalinux: 'AlmaLinux',
  alpinelinux: 'Alpine Linux',
  alpine: 'Alpine Linux',
  arch: 'Arch Linux',
  centos: 'CentOS',
  darwin: 'macOS',
  debian: 'Debian',
  fedora: 'Fedora',
  freebsd: 'FreeBSD',
  gentoo: 'Gentoo',
  istoreos: 'iStoreOS',
  kail: 'Kali',
  kali: 'Kali',
  linuxmint: 'Linux Mint',
  macos: 'macOS',
  manjaro: 'Manjaro',
  nixos: 'NixOS',
  opencloudos: 'OpenCloudOS',
  openwrt: 'OpenWrt',
  opensuse: 'openSUSE',
  oracle: 'Oracle Linux',
  proxmox: 'Proxmox VE',
  raspbian: 'Raspbian',
  rhel: 'RHEL',
  rocky: 'Rocky Linux',
  synology: 'Synology DSM',
  ubuntu: 'Ubuntu',
  windows: 'Windows',
}

export const prettyPlatform = (p = ''): string => {
  const raw = String(p || '').trim()
  if (!raw) return ''
  return PLATFORMS[raw.toLowerCase()] ?? raw[0].toUpperCase() + raw.slice(1)
}

/** "Intel Xeon 2 Virtual Core" -> ["Intel Xeon", 2] */
export function splitCpu(cpu = ''): [string, number] {
  const m = /^(.*?)\s+(\d+)\s+(Physical|Virtual)\s+Core$/i.exec(String(cpu).trim())
  return m ? [m[1], Number(m[2])] : [String(cpu).trim(), 0]
}

export function groupIndex(groups: NezhaGroup[] | null | undefined): Map<number, string[]> {
  const index = new Map<number, string[]>()
  for (const g of groups ?? []) {
    const name = String(g?.group?.name ?? '').trim()
    if (!name) continue
    for (const id of g.servers ?? []) {
      const list = index.get(id)
      if (list) list.push(name)
      else index.set(id, [name])
    }
  }
  return index
}

/* ---------- public_note (nezha-dash / Nazhua convention) ---------- */

interface PublicNote {
  billingDataMod?: {
    endDate?: string
    startDate?: string
    autoRenewal?: string
    cycle?: string
    amount?: string
  }
  planDataMod?: {
    trafficVol?: string
    trafficType?: string
  }
}

export interface NezhaBilling {
  price: string
  currency: string
  billing_cycle: string
  auto_renewal: '0' | '1'
  expire_date: string
}

const CYCLE_MONTHS: [RegExp, number][] = [
  [/^(月|月付|mo|month|monthly|m)$/i, 1],
  [/^(季|季付|q|quarter|quarterly)$/i, 3],
  [/^(半年|半年付|h|half|half[- ]?year|semi|semiannual|semi[- ]?annual)$/i, 6],
  [/^(年|年付|y|yr|year|yearly|annual|annually)$/i, 12],
  [/^(两年|二年|2y|2yr|two[- ]?years?|biennial)$/i, 24],
  [/^(三年|3y|3yr|three[- ]?years?|triennial)$/i, 36],
]

const MONTH_NAMES: Record<number, string> = {
  1: 'monthly',
  3: 'quarterly',
  6: 'semiannual',
  12: 'yearly',
  24: 'biennial',
  36: 'triennial',
}

export function cycleName(raw: string | undefined): string {
  const text = String(raw ?? '').trim()
  if (!text) return ''
  const hit = CYCLE_MONTHS.find(([re]) => re.test(text))
  if (hit) return MONTH_NAMES[hit[1]]
  const n = /^(\d+)\s*(?:个?月|mo|months?)$/i.exec(text)
  if (n) {
    const months = Number(n[1])
    if (months > 0) return MONTH_NAMES[months] ?? `${months}m`
  }
  const y = /^(\d+)\s*(?:年|y|years?)$/i.exec(text)
  if (y) {
    const months = Number(y[1]) * 12
    if (months > 0) return MONTH_NAMES[months] ?? `${months}m`
  }
  return ''
}

export function parsePublicNote(note?: string): NezhaBilling {
  const out: NezhaBilling = {
    price: '',
    currency: '$',
    billing_cycle: '',
    auto_renewal: '0',
    expire_date: '',
  }
  const text = String(note ?? '').trim()
  if (!text || text[0] !== '{') return out
  let parsed: PublicNote
  try {
    parsed = JSON.parse(text) as PublicNote
  } catch {
    return out
  }
  const b = parsed.billingDataMod
  if (b && typeof b === 'object') {
    const amount = String(b.amount ?? '').trim()
    if (amount === '0' || /^(free|免费)$/i.test(amount)) {
      out.price = '-1'
    } else {
      const num = /-?[\d,]+(?:\.\d+)?/.exec(amount)
      if (num) {
        const value = Number(num[0].replace(/,/g, ''))
        if (Number.isFinite(value)) out.price = String(value)
        const symbol = amount.replace(num[0], '').trim().slice(0, 4)
        out.currency = symbol || '$'
      }
    }
    out.billing_cycle = cycleName(b.cycle)
    const renewal = String(b.autoRenewal ?? '').trim().toLowerCase()
    out.auto_renewal = renewal === '1' || renewal === 'true' || renewal === 'yes' ? '1' : '0'
    const end = String(b.endDate ?? '').trim()
    if (end && !/^0000/.test(end)) {
      const iso = /^(\d{4}-\d{2}-\d{2})/.exec(end)
      if (iso) {
        const year = Number(iso[1].slice(0, 4))
        if (year > 2000) out.expire_date = iso[1]
      } else {
        const t = Date.parse(end)
        if (Number.isFinite(t)) {
          const year = new Date(t).getUTCFullYear()
          if (year > 2000) out.expire_date = new Date(t).toISOString().slice(0, 10)
        }
      }
    }
  }
  return out
}

/* ---------- mapping ---------- */

function gpuItems(gpu: string[] | undefined): GpuItem[] {
  return (gpu ?? []).filter(Boolean).map((name, i) => ({ id: String(i), name: String(name), info: null }))
}

export interface NezhaMapContext {
  groups: Map<number, string[]>
  /** Cached public_note for this server (Nezha only sends it on the first frame). */
  note?: string
  /** Frame clock in ms: server timestamps are compared against it, not the visitor's clock. */
  now: number
}

export function mapNezhaServer(s: NezhaServer, ctx: NezhaMapContext): Server {
  const h = s.host ?? {}
  const st = s.state ?? {}
  const rawActive = s.last_active ? Date.parse(s.last_active) : NaN
  const lastActive = Number.isFinite(rawActive) && rawActive > 0 ? rawActive : 0
  const now = Number.isFinite(ctx.now) && ctx.now > 0 ? ctx.now : Date.now()
  const online = lastActive > 0 && now - lastActive <= NEZHA_OFFLINE_AFTER_MS
  const cpuList = h.cpu ?? []
  const [cpuName, parsedCores] = splitCpu(cpuList[0] ?? '')
  const sockets = Math.max(1, cpuList.length)
  const cpuCores = parsedCores > 0 ? parsedCores * sockets : cpuList.length > 0 ? cpuList.length : 0
  const os = [prettyPlatform(h.platform), String(h.platform_version ?? '').trim()].filter(Boolean).join(' ')
  const groups = ctx.groups.get(s.id) ?? []
  const billing = parsePublicNote(ctx.note)
  const bootTime =
    Number(h.boot_time) > 0
      ? Number(h.boot_time)
      : Number(st.uptime) > 0
        ? Math.floor(now / 1000) - Number(st.uptime)
        : 0

  return {
    id: String(s.id),
    name: String(s.name || s.id),
    server_group: groups[0] ?? '',
    tags: '',
    price: billing.price,
    billing_cycle: billing.billing_cycle,
    auto_renewal: billing.auto_renewal,
    currency: billing.currency,
    expire_date: billing.expire_date,
    traffic_limit: '',
    traffic_calc_type: 'total',
    reset_day: 0,
    is_hidden: '0',
    // Nezha sorts by display_index descending.
    sort_order: -Number(s.display_index ?? 0),
    cpu: clampPct(st.cpu),
    load_avg: `${Number(st.load_1 ?? 0)} ${Number(st.load_5 ?? 0)} ${Number(st.load_15 ?? 0)}`,
    net_in_speed: Math.max(0, Number(st.net_in_speed ?? 0)),
    net_out_speed: Math.max(0, Number(st.net_out_speed ?? 0)),
    net_rx: Math.max(0, Number(st.net_in_transfer ?? 0)),
    net_tx: Math.max(0, Number(st.net_out_transfer ?? 0)),
    net_rx_monthly: 0,
    net_tx_monthly: 0,
    processes: Math.max(0, Number(st.process_count ?? 0)),
    tcp_conn: Math.max(0, Number(st.tcp_conn_count ?? 0)),
    udp_conn: Math.max(0, Number(st.udp_conn_count ?? 0)),
    // Nezha has no CFSM three-network probe fields; latency comes from service monitors on the detail page.
    ping_ct: false,
    ping_cu: false,
    ping_cm: false,
    ping_bd: false,
    ping_node_1: false,
    ping_node_2: false,
    ping_node_3: false,
    ping_node_4: false,
    loss_ct: false,
    loss_cu: false,
    loss_cm: false,
    loss_bd: false,
    loss_node_1: false,
    loss_node_2: false,
    loss_node_3: false,
    loss_node_4: false,
    ram_total: toMb(h.mem_total),
    ram_used: toMb(st.mem_used),
    swap_total: toMb(h.swap_total),
    swap_used: toMb(st.swap_used),
    disk_total: toMb(h.disk_total),
    disk_used: toMb(st.disk_used),
    cpu_cores: cpuCores,
    cpu_info: cpuName,
    gpu_info: gpuItems(h.gpu),
    arch: String(h.arch ?? '').trim(),
    os,
    kernel_version: '',
    region: String(s.country_code ?? '').trim().toUpperCase(),
    ip_v4: '0',
    ip_v6: '0',
    boot_time: String(bootTime),
    agent_version: String(h.version ?? '').trim(),
    last_updated: lastActive,
    timestamp: lastActive,
    is_online: online,
    _online: online,
    // Nezha's public API has no per-cycle traffic usage, so hide the quota meter (totals stay visible).
    sysConfig: { show_tf: false },
  }
}

/**
 * Maps one Nezha WebSocket frame and remembers each server's `public_note`: the dashboard only
 * includes it in the first frame after a socket connects, so it would otherwise vanish.
 */
export function mapNezhaFrame(
  frame: NezhaFrame,
  groups: Map<number, string[]>,
  notes: Map<number, string>,
): Server[] {
  const list = Array.isArray(frame.servers) ? frame.servers : []
  const now = Number(frame.now) > 0 ? Number(frame.now) : Date.now()
  const out: Server[] = []
  for (const s of list) {
    if (!s || typeof s.id !== 'number') continue
    if (typeof s.public_note === 'string' && s.public_note.trim()) notes.set(s.id, s.public_note)
    out.push(mapNezhaServer(s, { groups, note: notes.get(s.id), now }))
  }
  return out
}

/* ---------- site config ---------- */

/** Runtime options from `config.js` (`window.GlyphscapeConfig`), flat or under `theme_options`. */
export function readRuntimeConfig(): Record<string, unknown> {
  if (typeof window === 'undefined') return {}
  const raw = (window as unknown as { GlyphscapeConfig?: unknown }).GlyphscapeConfig
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const rec = raw as Record<string, unknown>
  const nested = rec.theme_options
  if (nested && typeof nested === 'object' && !Array.isArray(nested)) {
    return { ...rec, ...(nested as Record<string, unknown>) }
  }
  return rec
}

/** Nezha stores `zh_CN` / `zh-TW` / `en_US`; the theme's tables know `zh`, `zh-TW` and `en`. */
export function nezhaLanguage(raw: unknown): string | undefined {
  const v = String(raw ?? '').trim().toLowerCase().replace(/_/g, '-')
  if (!v) return undefined
  if (v === 'zh-tw' || v === 'zh-hk' || v === 'zh-mo' || v.startsWith('zh-hant')) return 'zh-TW'
  if (v === 'zh' || v === 'zh-cn' || v === 'zh-sg' || v.startsWith('zh-hans')) return 'zh'
  return 'en'
}

export function nezhaSettingToSiteConfig(setting: NezhaSetting | null | undefined): SiteConfig {
  const cfg = setting?.config ?? {}
  const runtime = readRuntimeConfig()
  const runtimeTitle = typeof runtime.site_title === 'string' ? runtime.site_title.trim() : ''
  return {
    version: String(setting?.version ?? ''),
    is_public: true,
    authorization: false,
    turnstile_enabled: false,
    turnstile_site_key: '',
    site_title: runtimeTitle || String(cfg.site_name ?? '').trim() || 'Nezha',
    default_language: nezhaLanguage(cfg.language),
    theme_options: runtime,
    verified: false,
    turnstile_verified: null,
    frontend_ws_timeout_minutes: 0,
    long_history_points: 0,
    tsdb_enabled: Boolean(setting?.tsdb_enabled),
  }
}
