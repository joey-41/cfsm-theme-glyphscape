/** Thin JSON client for the Nezha dashboard API (same origin, cookie auth when present). */

export interface NezhaResponse<T> {
  status: number
  data?: T
  error?: string
}

function errorText(body: unknown, fallback: string): string {
  if (body && typeof body === 'object') {
    const rec = body as Record<string, unknown>
    if (typeof rec.error === 'string' && rec.error.trim()) return rec.error
    if (typeof rec.message === 'string' && rec.message.trim()) return rec.message
  }
  return fallback
}

export async function nezhaRequest<T = unknown>(
  path: string,
  init: RequestInit & { timeoutMs?: number } = {},
): Promise<NezhaResponse<T>> {
  const { timeoutMs = 15000, ...rest } = init
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(path, {
      credentials: 'include',
      ...rest,
      signal: controller.signal,
    })
    let body: unknown = null
    try {
      body = await res.json()
    } catch {
      // empty or non-JSON body
    }
    if (!res.ok) {
      return { status: res.status, error: errorText(body, `HTTP ${res.status}`) }
    }
    if (body && typeof body === 'object' && 'success' in (body as Record<string, unknown>)) {
      const envelope = body as { success?: boolean; data?: T; error?: string }
      if (envelope.success === false) {
        return { status: res.status, error: errorText(body, `HTTP ${res.status}`) }
      }
      return { status: res.status, data: envelope.data as T }
    }
    return { status: res.status, data: body as T }
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      return { status: 0, error: 'timeout' }
    }
    return { status: 0, error: err instanceof Error ? err.message : 'Network error' }
  } finally {
    clearTimeout(timer)
  }
}
