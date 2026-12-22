// @vitest-environment jsdom
import { act } from "react"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import type { PingLayout, ProbeLine } from "@/components/CardPing"
import type { Server } from "@/types/cfsm"

const line = (key: string, name: string, latest: number | null | undefined, loss: number | null | undefined = undefined): ProbeLine => ({
  id: 0, key, name, latest, loss, slots: [], slotTimes: [], series: [], typical: null,
})

// The issue's case: eight v4/v6 lines, one with loss, ordered v4 left / v6 right.
const EIGHT = [
  line("ct", "电信v4", 205), line("node_1", "电信v6", 136, 66),
  line("cu", "联通v4", 85), line("node_2", "联通v6", 85),
  line("cm", "移动v4", 85), line("node_3", "移动v6", 85),
  line("bd", "全球v4", 1), line("node_4", "全球v6", null, null),
]

describe("PingSummaryLines (detail page latency)", () => {
  let mod: typeof import("@/components/CardPing")
  let dom: typeof import("react-dom/client")

  beforeAll(async () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    ;[mod, dom] = await Promise.all([import("@/components/CardPing"), import("react-dom/client")])
  })
  afterAll(() => {
    document.body.innerHTML = ""
  })

  const draw = (lines: ProbeLine[], layout?: PingLayout, onClick?: () => void) => {
    const host = document.createElement("div")
    document.body.append(host)
    const root = dom.createRoot(host)
    act(() => root.render(<mod.PingSummaryLines lines={lines} layout={layout} onClick={onClick} />))
    const box = host.firstElementChild as HTMLElement
    const rows = [...host.querySelectorAll<HTMLElement>("[data-probe]")]
    return { host, box, rows, done: () => act(() => root.unmount()) }
  }

  it("puts each carrier in its own name / loss / latency columns, with no dot separators", () => {
    const { host, box, rows, done } = draw(EIGHT, "rows", () => {})
    expect(box.tagName).toBe("BUTTON")
    expect(box.className).toContain("inline-grid")
    expect(box.className).toContain("grid-cols-[minmax(0,auto)_auto_auto]")
    expect(rows.map((r) => r.dataset.probe)).toEqual(["ct", "node_1", "cu", "node_2", "cm", "node_3", "bd", "node_4"])
    for (const r of rows) expect(r.children).toHaveLength(3)
    expect(rows.map((r) => r.children[0].textContent)).toEqual(EIGHT.map((l) => l.name))
    // Latency is the last column, so it ends at the right edge like the other facts.
    expect(rows[0].children[2].textContent).toBe("205 ms")
    expect(rows[1].children[1].textContent).toBe("(66.0%)")
    expect(rows[1].children[2].textContent).toBe("136 ms")
    expect(rows[0].children[1].textContent).toBe("")
    expect(host.textContent).not.toContain("·")
    done()
  })

  it("stays one carrier per row in the single-column layout", () => {
    const { box, rows, done } = draw(EIGHT, "rows")
    expect(box.className).not.toContain("@md:grid-cols")
    expect(rows.some((r) => r.children[0].className.includes("@md:pl-6"))).toBe(false)
    done()
  })

  it("pairs carriers left / right like the cards in the two-column layout, once the column is wide", () => {
    const { box, rows, done } = draw(EIGHT, "grid")
    expect(box.className).toContain("@md:grid-cols-[minmax(0,auto)_auto_auto_minmax(0,auto)_auto_auto]")
    // Only the right-hand carrier of each pair gets the gap before it.
    expect(rows.map((r) => r.children[0].className.includes("@md:pl-6"))).toEqual([false, true, false, true, false, true, false, true])
    done()
  })

  it("does not pair a lone carrier, and renders without a button when not clickable", () => {
    const { box, done } = draw([line("ct", "电信", 30)], "grid")
    expect(box.tagName).toBe("SPAN")
    expect(box.className).not.toContain("@md:grid-cols")
    done()
  })
})

vi.mock("@/lib/nezha/history", async (orig) => ({
  ...(await orig<typeof import("@/lib/nezha/history")>()),
  fetchNezhaHistory: () => new Promise(() => {}),
}))

describe("NodeDetail latency fact", () => {
  let detail: typeof import("@/components/NodeDetail")
  let card: typeof import("@/components/CardPing")
  let adapter: typeof import("@/lib/cfsmAdapter")
  let dom: typeof import("react-dom/client")

  beforeAll(async () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} })
    ;[detail, card, adapter, dom] = await Promise.all([
      import("@/components/NodeDetail"),
      import("@/components/CardPing"),
      import("@/lib/cfsmAdapter"),
      import("react-dom/client"),
    ])
  })
  afterAll(() => vi.unstubAllGlobals())

  const server = {
    id: "1", name: "Node 1", server_group: "", tags: "", region: "jp", os: "Debian GNU/Linux 12", cpu_cores: 2,
    is_online: true, last_updated: Date.now(), timestamp: Date.now(), boot_time: String(Math.floor(Date.now() / 1000) - 86400),
    cpu: 20, ram_total: 2048, ram_used: 512, disk_total: 20480, disk_used: 4096,
    traffic_limit: "1TB", traffic_calc_type: "both", net_rx_monthly: 1e9, net_tx_monthly: 1e9, reset_day: 9,
    price: "", billing_cycle: "", currency: "", expire_date: "",
    ping_ct: 30, ping_cu: 40, ping_cm: 50, ping_bd: 60, loss_ct: 0, loss_cu: 0, loss_cm: 0, loss_bd: 0,
  } as unknown as Server

  it.each(["rows", "grid"] as const)("lays the latency out by the cards' %s layout, in a sized column", (layout) => {
    const host = document.createElement("div")
    document.body.append(host)
    const root = dom.createRoot(host)
    act(() =>
      root.render(
        <card.PingConfig.Provider value={{ show: true, probes: "", layout, style: "blocks", emptyMode: "compact" }}>
          <detail.NodeDetail
            node={adapter.serverToNode(server)}
            allowLongHistory={false}
            price={false}
            rates={{ cny: { CNY: 1, USD: 7 }, date: "", live: false }}
            primary="CNY"
          />
        </card.PingConfig.Provider>,
      ),
    )
    const rows = [...host.querySelectorAll<HTMLElement>("[data-probe]")]
    expect(rows.map((r) => r.dataset.probe)).toEqual(["ct", "cu", "cm", "bd"])
    const grid = rows[0].parentElement!
    expect(grid.className.includes("@md:grid-cols")).toBe(layout === "grid")
    // The @md pairing reads the width of the section around it.
    expect(grid.closest("section")?.className).toContain("@container")
    act(() => root.unmount())
  })
})
