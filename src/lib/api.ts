import { useCallback, useEffect, useRef, useState } from 'react'

import type {
  DiskIoMetrics,
  GpuItem,
  LatencyWindowPoint,
  Server,
  SiteConfig,
  SysConfig,
} from '@/types/cfsm'
import { serverToNode } from './cfsmAdapter'
import { tk } from './i18n'
import { groupIndex, mapNezhaFrame } from './nezha/adapter'
import { nezhaRequest } from './nezha/http'
import { NezhaWsManager } from './nezha/ws'
import type { NezhaFrame, NezhaGroup } from './nezha/types'
import type { RouteEntry } from './routeType'
import type { UnlockInfo } from './unlock'

export type Metrics = {
  uptime: number
  cpu: number
  load: [number, number, number]
  mem_total: number
  mem_used: number
  swap_total: number
  swap_used: number
  disk_total: number
  disk_used: number
  net_rx: number
  net_tx: number
  total_rx: number
  total_tx: number
  month_rx: number
  month_tx: number
  tcp: number
  udp: number
  procs: number
}

export type Node = {
  id: string
  rawId: string
  apiBase: string
  siteName?: string
  name: string
  sort: number
  public: boolean
  online: boolean
  /** ISO 3166-1 alpha-2 upper-case, or empty. */
  country: string
  group?: string
  public_remark?: string
  tagsList: string[]
  last_seen: number
  last_seen_ago?: number | null
  metrics: Metrics | null
  os: string
  kernel: string
  arch: string
  virt: string
  cpu_name: string
  cpu_cores: number
  mem_total: number
  swap_total: number
  disk_total: number
  agent_version: string
  price: number
  /** A price was set: free (`price` 0) when the hub stores `-1` or `0`, false when it stores none and shows no price. */
  priced: boolean
  currency: string
  billing_cycle: string
  expires_at: string | null
  expires_in?: number | null
  traffic_limit: number
  traffic_mode: string
  traffic_reset_day: number
  total_rx: number
  total_tx: number
  month_rx: number
  month_tx: number
  month_used?: number
  month_start: string
  day_rx: number
  day_tx: number
  ipv4Ok: boolean
  ipv6Ok: boolean
  diskIo?: DiskIoMetrics
  gpuItems: GpuItem[]
  cfsmServer: Server
  cfsmPing?: LatencyWindowPoint[]
  cfsmLoss?: LatencyWindowPoint[]
  routes: RouteEntry[]
  /** Streaming / AI unlock checks (Sa3ura hub fork); null when the hub sent none. */
  unlock: UnlockInfo | null
  siteConfig?: Partial<SiteConfig> | null
  sysConfig?: SysConfig
  hostname?: string
  ip?: string
  remark?: string
}

/** Every group in use, in the order of the first node carrying it. */
export function groupsOf(nodes: Pick<Node, 'group'>[]): string[] {
  return [...new Set(nodes.map((n) => n.group ?? '').filter(Boolean))]
}

export const SPEED_WINDOW = 10 * 60_000
type Speeds = Map<string, { rx: number; tx: number }>
export const speedHistory: { at: number; speeds: Speeds }[] = []

function trimSpeeds(now: number) {
  while (speedHistory.length && speedHistory[0].at < now - SPEED_WINDOW) speedHistory.shift()
}

export function sample(nodes: Node[], at = Date.now()) {
  const speeds: Speeds = new Map()
  for (const n of nodes) {
    if (n.online && n.metrics) speeds.set(n.id, { rx: n.metrics.net_rx, tx: n.metrics.net_tx })
  }
  speedHistory.push({ at, speeds })
  trimSpeeds(at)
}

/** The throughput line of the nodes `ids`: their sum in each entry kept, with its time. */
export function throughput(ids: Iterable<string>): { at: number; rx: number; tx: number }[] {
  const wanted = [...ids]
  return speedHistory.map(({ at, speeds }) => {
    const total = { at, rx: 0, tx: 0 }
    for (const id of wanted) {
      const speed = speeds.get(id)
      if (speed) {
        total.rx += speed.rx
        total.tx += speed.tx
      }
    }
    return total
  })
}

/**
 * One node's own throughput line: only the entries that sampled it (online with
 * metrics), so an offline stretch reads as a gap rather than a drop to zero.
 */
export function nodeThroughput(id: string): { at: number; rx: number; tx: number }[] {
  const out: { at: number; rx: number; tx: number }[] = []
  for (const { at, speeds } of speedHistory) {
    const speed = speeds.get(id)
    if (speed) out.push({ at, rx: speed.rx, tx: speed.tx })
  }
  return out
}

/** Gap (ms) between two samples past which a throughput line breaks instead of bridging. */
export const SPEED_GAP = 30_000
const GRAIN = 10_000

/**
 * Averages a throughput line into 10 s bins, so a 1 s WS feed and a slow agent
 * draw at the same density. Isolated samples (a gap on both sides) pass through.
 */
export function evenGrain(history: { at: number; rx: number; tx: number }[]) {
  const out: { at: number; rx: number; tx: number }[] = []
  let bin: { key: number; at: number; rx: number; tx: number; n: number } | null = null
  const flush = () => {
    if (bin) out.push({ at: bin.at / bin.n, rx: bin.rx / bin.n, tx: bin.tx / bin.n })
    bin = null
  }
  for (let i = 0; i < history.length; i++) {
    const s = history[i]
    const next = history[i + 1]
    const prev = history[i - 1]
    const coarse = (!prev || s.at - prev.at > SPEED_GAP) && (!next || next.at - s.at > SPEED_GAP)
    if (coarse) {
      flush()
      out.push(s)
      continue
    }
    const key = Math.floor(s.at / GRAIN)
    if (bin && bin.key !== key) flush()
    bin ??= { key, at: 0, rx: 0, tx: 0, n: 0 }
    bin.at += s.at
    bin.rx += s.rx
    bin.tx += s.tx
    bin.n++
  }
  flush()
  return out
}

function same(a: unknown, b: unknown, depth = 2): boolean {
  if (Object.is(a, b)) return true
  if (!depth || typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  const keys = Object.keys(a)
  if (keys.length !== Object.keys(b).length) return false
  return keys.every((k) => same((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], depth - 1))
}

export function reuseNodes(previous: Map<string, Node>, next: Node[]): Node[] {
  return next.map((node) => {
    const old = previous.get(node.id)
    return old && same(old, node) ? old : node
  })
}

export interface UseCfsmNodesParams {
  ready: boolean
  primaryConfig: SiteConfig | null
  /** The UI language: nodes carry carrier names in it, so a switch re-maps them. */
  lang?: string
}

/** Fail into the retry state when the dashboard never sends a first frame. */
const FIRST_FRAME_TIMEOUT_MS = 15_000

/**
 * Nezha live nodes: `/api/v1/ws/server` pushes a full snapshot every ~2 s, so the hook maps each
 * frame through the adapter and keeps the theme's `Node` shape (speed history, grouping, sort).
 * `public_note`s arrive only in the first frame after connecting and are cached across frames.
 */
export function useCfsmNodes({ ready, primaryConfig, lang }: UseCfsmNodesParams) {
  const [nodes, setNodes] = useState<Node[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [wsDown, setWsDown] = useState(false)

  const serversRef = useRef<Server[]>([])
  const previousNodesRef = useRef<Map<string, Node>>(new Map())
  const managerRef = useRef<NezhaWsManager | null>(null)
  const groupsRef = useRef<Map<number, string[]>>(new Map())
  const notesRef = useRef<Map<number, string>>(new Map())
  const lastFrameRef = useRef<NezhaFrame | null>(null)
  const configRef = useRef<SiteConfig | null>(primaryConfig)
  configRef.current = primaryConfig

  const commitServers = useCallback((rawList: Server[]) => {
    serversRef.current = rawList
    const cfg = configRef.current
    const mapped = rawList.map((s) => serverToNode(s, cfg, cfg?.site_title))
    const reused = reuseNodes(previousNodesRef.current, mapped)
    previousNodesRef.current = new Map(reused.map((n) => [n.id, n]))
    sample(reused, Date.now())
    setNodes(reused)
  }, [])

  const refreshGroups = useCallback(async () => {
    const res = await nezhaRequest<NezhaGroup[]>('/api/v1/server-group')
    if (res.error || !Array.isArray(res.data)) return
    groupsRef.current = groupIndex(res.data)
    if (lastFrameRef.current) {
      commitServers(mapNezhaFrame(lastFrameRef.current, groupsRef.current, notesRef.current))
    }
  }, [commitServers])

  const reloadNow = useCallback(async () => {
    void refreshGroups()
    managerRef.current?.reconnectNow()
  }, [refreshGroups])

  const retryWs = useCallback(() => {
    managerRef.current?.reconnectNow()
  }, [])

  const retryLoad = useCallback(async () => {
    setError(null)
    await reloadNow()
  }, [reloadNow])

  const resumeWs = useCallback(() => {
    managerRef.current?.reconnectNow()
  }, [])

  useEffect(() => {
    if (!ready) {
      managerRef.current?.stop()
      managerRef.current = null
      return
    }
    setError(null)
    void refreshGroups()

    let firstFrame = false
    const failTimer = window.setTimeout(() => {
      if (firstFrame) return
      setError(tk('加载节点列表失败'))
    }, FIRST_FRAME_TIMEOUT_MS)

    const manager = new NezhaWsManager({
      onFrame: (frame) => {
        if (!firstFrame) {
          firstFrame = true
          clearTimeout(failTimer)
        }
        lastFrameRef.current = frame
        const mapped = mapNezhaFrame(frame, groupsRef.current, notesRef.current)
        commitServers(mapped)
        setError(null)
      },
      onStatusChange: setWsDown,
    })
    managerRef.current = manager
    manager.start()

    return () => {
      clearTimeout(failTimer)
      manager.stop()
      if (managerRef.current === manager) managerRef.current = null
    }
  }, [ready, refreshGroups, commitServers])

  // Route labels are translated when servers are mapped; re-map the frame already held on a switch.
  const mappedLang = useRef(lang)
  useEffect(() => {
    if (mappedLang.current === lang) return
    mappedLang.current = lang
    if (lastFrameRef.current) {
      commitServers(mapNezhaFrame(lastFrameRef.current, groupsRef.current, notesRef.current))
    }
  }, [lang, commitServers])

  return { nodes, error, wsDown, resumeWs, retryWs, reloadNow, retryLoad }
}
