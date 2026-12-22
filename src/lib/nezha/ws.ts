import type { NezhaFrame } from './types'

export interface NezhaWsCallbacks {
  onFrame: (frame: NezhaFrame) => void
  /** A socket the page wants (visible, started) is not open: dropped, retrying or connecting. */
  onStatusChange?: (down: boolean) => void
}

const RECONNECT_BASE_MS = 1000
const RECONNECT_MAX_MS = 30_000
/**
 * Nezha pushes a frame every 2 s. A socket silent this long is taken for dead and replaced;
 * browsers cannot see WebSocket control frames, so silence in the data stream is the signal.
 */
const SILENCE_MS = 15_000

function wsServerUrl(): string {
  const u = new URL('/api/v1/ws/server', window.location.origin)
  u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:'
  return u.toString()
}

/**
 * Live feed of the Nezha dashboard (`/api/v1/ws/server`). Each frame is a full snapshot of the
 * servers the visitor may see, so the manager reconnects, pauses while the tab is hidden, and
 * reports status; mapping the frame is left to the caller.
 */
export class NezhaWsManager {
  private readonly url = wsServerUrl()
  private readonly callbacks: NezhaWsCallbacks
  private stopped = true
  private socket: WebSocket | null = null
  private reconnectTimer: number | null = null
  private silenceTimer: number | null = null
  private attempts = 0
  private reportedDown = false
  private visibilityHandler: (() => void) | null = null
  private onlineHandler: (() => void) | null = null

  constructor(callbacks: NezhaWsCallbacks) {
    this.callbacks = callbacks
  }

  start() {
    if (!this.stopped) return
    this.stopped = false
    this.attempts = 0
    this.bindListeners()
    this.connect()
  }

  stop() {
    this.stopped = true
    this.unbindListeners()
    this.clearReconnect()
    this.clearSilence()
    this.closeSocket()
    this.reportedDown = false
  }

  /** Retries a socket that is not open now, skipping any backoff wait. */
  reconnectNow() {
    if (this.stopped) return
    this.attempts = 0
    this.clearReconnect()
    this.clearSilence()
    if (this.socket) {
      this.closeSocket()
      this.emitStatus()
    }
    if (this.hidden()) return
    this.connect()
  }

  private hidden() {
    return typeof document !== 'undefined' && document.visibilityState === 'hidden'
  }

  private emitStatus() {
    const down = !this.stopped && !this.hidden() && this.socket?.readyState !== WebSocket.OPEN
    if (down === this.reportedDown) return
    this.reportedDown = down
    this.callbacks.onStatusChange?.(down)
  }

  private bindListeners() {
    this.unbindListeners()
    if (typeof document !== 'undefined') {
      this.visibilityHandler = () => {
        if (this.stopped) return
        if (document.visibilityState === 'hidden') {
          // Close on purpose while hidden; resume with a fresh snapshot when shown again.
          this.clearReconnect()
          this.clearSilence()
          this.closeSocket()
          this.emitStatus()
        } else {
          this.attempts = 0
          this.connect()
        }
      }
      document.addEventListener('visibilitychange', this.visibilityHandler)
    }
    if (typeof window !== 'undefined') {
      this.onlineHandler = () => this.reconnectNow()
      window.addEventListener('online', this.onlineHandler)
    }
  }

  private unbindListeners() {
    if (this.visibilityHandler && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.visibilityHandler)
    }
    if (this.onlineHandler && typeof window !== 'undefined') {
      window.removeEventListener('online', this.onlineHandler)
    }
    this.visibilityHandler = null
    this.onlineHandler = null
  }

  private clearReconnect() {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
  }

  private clearSilence() {
    if (this.silenceTimer !== null) {
      clearTimeout(this.silenceTimer)
      this.silenceTimer = null
    }
  }

  private closeSocket() {
    const ws = this.socket
    this.socket = null
    if (!ws) return
    ws.onopen = null
    ws.onmessage = null
    ws.onclose = null
    ws.onerror = null
    try {
      ws.close()
    } catch {
      // ignore
    }
  }

  private armSilence(ws: WebSocket) {
    this.clearSilence()
    this.silenceTimer = window.setTimeout(() => {
      this.silenceTimer = null
      if (this.socket !== ws || this.stopped) return
      this.loseSocket(ws)
    }, SILENCE_MS)
  }

  private loseSocket(ws: WebSocket) {
    if (this.socket !== ws) return
    this.closeSocket()
    this.emitStatus()
    if (this.stopped || this.hidden()) return
    this.scheduleReconnect()
  }

  private scheduleReconnect() {
    if (this.reconnectTimer !== null || this.stopped || this.hidden()) return
    this.attempts += 1
    const delay = Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * 2 ** (this.attempts - 1))
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null
      this.connect()
    }, delay)
  }

  private connect() {
    if (this.stopped || this.hidden()) return
    if (typeof WebSocket === 'undefined') return
    const current = this.socket
    if (current && (current.readyState === WebSocket.OPEN || current.readyState === WebSocket.CONNECTING)) return

    let ws: WebSocket
    try {
      ws = new WebSocket(this.url)
    } catch {
      this.emitStatus()
      this.scheduleReconnect()
      return
    }
    this.socket = ws
    this.emitStatus()

    ws.onopen = () => {
      if (this.socket !== ws) return
      this.attempts = 0
      this.emitStatus()
      this.armSilence(ws)
    }

    ws.onmessage = (ev) => {
      if (this.socket !== ws) return
      this.armSilence(ws)
      try {
        const frame = JSON.parse(String(ev.data)) as NezhaFrame
        if (!frame || typeof frame !== 'object' || typeof frame.now !== 'number') return
        this.callbacks.onFrame(frame)
      } catch {
        // ignore malformed frames
      }
    }

    ws.onclose = () => this.loseSocket(ws)
    ws.onerror = () => {
      // onclose handles reconnect
    }
  }
}
