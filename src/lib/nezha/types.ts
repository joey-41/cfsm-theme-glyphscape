/**
 * Wire types of the Nezha monitoring dashboard (v1 API, tested against v2.13).
 * Mirrors the JSON returned by `/api/v1/ws/server`, `/api/v1/server-group`,
 * `/api/v1/server/:id/service`, `/api/v1/server/:id/metrics` and `/api/v1/setting`.
 */

export interface NezhaHost {
  platform?: string
  platform_version?: string
  cpu?: string[]
  gpu?: string[]
  mem_total?: number
  disk_total?: number
  swap_total?: number
  arch?: string
  virtualization?: string
  boot_time?: number
  version?: string
}

export interface NezhaState {
  cpu?: number
  mem_used?: number
  swap_used?: number
  disk_used?: number
  net_in_transfer?: number
  net_out_transfer?: number
  net_in_speed?: number
  net_out_speed?: number
  uptime?: number
  load_1?: number
  load_5?: number
  load_15?: number
  tcp_conn_count?: number
  udp_conn_count?: number
  process_count?: number
  temperatures?: { Name: string; Temperature: number }[]
  gpu?: number[]
  gpus?: { utilization: number; memory_used?: number; memory_total?: number }[]
}

export interface NezhaServer {
  id: number
  name: string
  public_note?: string
  display_index?: number
  country_code?: string
  last_active?: string
  host?: NezhaHost
  state?: NezhaState
}

/** `/api/v1/ws/server` frame: a full snapshot of every server the viewer may see. */
export interface NezhaFrame {
  now: number
  online?: number
  servers?: NezhaServer[]
}

export interface NezhaGroup {
  group: { id: number; name: string }
  servers: number[] | null
}

export interface NezhaSetting {
  config?: {
    site_name?: string
    language?: string
    custom_code?: string
  }
  version?: string
  tsdb_enabled?: boolean
}

export interface NezhaServiceInfo {
  monitor_id: number
  server_id?: number
  monitor_name: string
  server_name?: string
  display_index?: number
  created_at?: (number | null)[] | null
  avg_delay?: (number | null)[] | null
}

export interface NezhaMetricPoint {
  ts: number
  value: number
}

export interface NezhaMetrics {
  server_id: number
  server_name?: string
  metric: string
  data_points?: NezhaMetricPoint[]
}
