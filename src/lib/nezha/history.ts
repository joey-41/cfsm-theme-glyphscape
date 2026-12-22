import type { MappedHistory } from '@/lib/cfsmAdapter'
import type { Node } from '@/lib/api'
import { tk } from '@/lib/i18n'
import { nezhaRequest } from './http'
import type { NezhaMetrics, NezhaServiceInfo } from './types'

export type NezhaPeriod = '1d' | '7d' | '30d'

/** Nezha only serves 1d history to guests; longer ranges need a signed-in session. */
export function periodForHours(hours: number, allowLongHistory: boolean): NezhaPeriod {
  if (!allowLongHistory || hours <= 24) return '1d'
  return hours > 168 ? '30d' : '7d'
}

/** Nezha timestamps are ms in the v1 API; accept seconds as well. */
function toSeconds(ts: number): number {
  if (!Number.isFinite(ts) || ts <= 0) return 0
  return ts >= 1e12 ? Math.floor(ts / 1000) : Math.floor(ts)
}

function medianStep(times: number[]): number {
  if (times.length < 2) return 60
  const sorted = [...new Set(times)].sort((a, b) => a - b)
  const diffs: number[] = []
  for (let i = 1; i < sorted.length; i++) {
    const d = sorted[i] - sorted[i - 1]
    if (d > 0) diffs.push(d)
  }
  if (!diffs.length) return 60
  diffs.sort((a, b) => a - b)
  return Math.max(10, diffs[(diffs.length - 1) >> 1])
}

interface ServiceSeries {
  id: number
  name: string
  /** [ts seconds, raw avg delay] pairs, ascending. */
  points: [number, number][]
}

/**
 * Maps Nezha's service-monitor history (`/api/v1/server/:id/service`) onto the theme's chart model:
 * each ping monitor becomes a latency line, and a bucket without a successful response (`avg_delay`
 * missing or 0) is drawn as a timeout. Nezha reports no packet loss, so loss is the share of such
 * buckets in the window.
 */
export function mapNezhaServices(services: NezhaServiceInfo[], hours: number): MappedHistory {
  const series: ServiceSeries[] = []
  let latest = 0

  for (const s of services ?? []) {
    const id = Number(s?.monitor_id)
    if (!Number.isFinite(id) || id <= 0) continue
    const name = String(s.monitor_name ?? '').trim() || `#${id}`
    const created = Array.isArray(s.created_at) ? s.created_at : []
    const delays = Array.isArray(s.avg_delay) ? s.avg_delay : []
    const byTs = new Map<number, number>()
    for (let i = 0; i < created.length; i++) {
      const ts = toSeconds(Number(created[i] ?? 0))
      if (ts <= 0) continue
      const raw = Number(delays[i])
      byTs.set(ts, Number.isFinite(raw) ? raw : 0)
      if (ts > latest) latest = ts
    }
    const points = [...byTs.entries()].sort((a, b) => a[0] - b[0])
    series.push({ id, name, points })
  }

  const end = latest > 0 ? latest : Math.floor(Date.now() / 1000)
  const cutoff = end - Math.max(0, hours) * 3600
  const probes: Record<string, string> = {}
  const loss: Record<string, number> = {}
  const ping: MappedHistory['ping'] = []
  const times: number[] = []

  for (const s of series) {
    probes[String(s.id)] = s.name
    const kept = s.points.filter(([ts]) => ts >= cutoff)
    let failed = 0
    for (const [ts, delay] of kept) {
      const ok = Number.isFinite(delay) && delay > 0
      if (!ok) failed += 1
      ping.push({ task_id: s.id, ts, latency: ok ? delay : null, ...(ok ? {} : { loss: 100 }) })
      times.push(ts)
    }
    if (kept.length > 0 && failed > 0) loss[String(s.id)] = (failed / kept.length) * 100
  }

  ping.sort((a, b) => a.ts - b.ts)
  return { metrics: [], ping, probes, loss, step: medianStep(times), rows: [] }
}

const METRICS: {
  name: string
  assign: (row: MappedHistory['metrics'][number], value: number) => void
}[] = [
  { name: 'cpu', assign: (r, v) => (r.cpu = v) },
  { name: 'memory', assign: (r, v) => (r.mem_used = v) },
  { name: 'swap', assign: (r, v) => (r.swap_used = v) },
  { name: 'disk', assign: (r, v) => (r.disk_used = v) },
  { name: 'net_in_speed', assign: (r, v) => (r.net_rx = v) },
  { name: 'net_out_speed', assign: (r, v) => (r.net_tx = v) },
  { name: 'tcp_conn', assign: (r, v) => (r.tcp = v) },
  { name: 'udp_conn', assign: (r, v) => (r.udp = v) },
  { name: 'process_count', assign: (r, v) => (r.procs = v) },
]

/** Joins per-metric TSDB series (same downsampling buckets) into the theme's metric rows. */
export function mapNezhaMetrics(series: { metric: string; points: { ts: number; value: number }[] }[], hours: number): MappedHistory['metrics'] {
  const rows = new Map<number, MappedHistory['metrics'][number]>()
  for (const entry of series) {
    const target = METRICS.find((m) => m.name === entry.metric)
    if (!target) continue
    for (const p of entry.points ?? []) {
      const ts = toSeconds(Number(p?.ts ?? 0))
      const value = Number(p?.value)
      if (ts <= 0 || !Number.isFinite(value) || value < 0) continue
      const row =
        rows.get(ts) ??
        ({ ts, cpu: 0, mem_used: 0, disk_used: 0, net_rx: 0, net_tx: 0 } as MappedHistory['metrics'][number])
      target.assign(row, value)
      rows.set(ts, row)
    }
  }
  const list = [...rows.values()].sort((a, b) => a.ts - b.ts)
  if (!list.length) return []
  const cutoff = list[list.length - 1].ts - Math.max(0, hours) * 3600
  return list.filter((r) => r.ts >= cutoff)
}

/**
 * Loads the detail page's history from Nezha. Service monitors always provide the latency tab;
 * resource history comes from TSDB when the dashboard has it enabled, and otherwise the page's
 * live buffer fills the charts while it is open.
 */
export async function fetchNezhaHistory(
  node: Node,
  hours: number,
  opts: { tsdbEnabled?: boolean; allowLongHistory?: boolean } = {},
): Promise<MappedHistory> {
  const id = encodeURIComponent(String(node.rawId || node.id))
  const period = periodForHours(hours, Boolean(opts.allowLongHistory))

  const serviceRes = await nezhaRequest<NezhaServiceInfo[]>(
    `/api/v1/server/${id}/service?period=${period}`,
    { timeoutMs: 20000 },
  )
  if (serviceRes.error) throw new Error(serviceRes.error)
  const mapped = mapNezhaServices(Array.isArray(serviceRes.data) ? serviceRes.data : [], hours)

  if (!opts.tsdbEnabled) return mapped

  const metricResults = await Promise.all(
    METRICS.map(async (m) => {
      const res = await nezhaRequest<NezhaMetrics>(
        `/api/v1/server/${id}/metrics?metric=${m.name}&period=${period}`,
        { timeoutMs: 20000 },
      )
      if (res.error || !res.data) return { metric: m.name, points: [] }
      return { metric: m.name, points: res.data.data_points ?? [] }
    }),
  )
  const metrics = mapNezhaMetrics(metricResults, hours)
  const times = metrics.map((r) => r.ts)
  const step = metrics.length > 1 ? medianStep(times) : mapped.step
  return { ...mapped, metrics, step }
}

export const NEZHA_HISTORY_ERROR = tk('无法读取历史数据')
