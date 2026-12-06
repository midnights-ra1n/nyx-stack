// The home page reads both servers through the app, which signs in with the saved accounts
// and only reads (`server_get`). Its cards are kept in a file on this computer (`get_home`).

export const invoke = <T,>(cmd: string, args?: Record<string, unknown>): Promise<T> =>
  (globalThis as unknown as { __TAURI__: { core: { invoke: (c: string, a?: Record<string, unknown>) => Promise<T> } } }).__TAURI__.core.invoke(cmd, args)

export type Which = "monitor" | "manager"
export const HOME = "/~home"
export const base = (w: Which) => `/~${w}`

/** Where a request of the page goes: the saved cards, a server's API, or nowhere. */
export function target(path: string): { home: true } | { which: Which; path: string } | null {
  if (path === HOME) return { home: true }
  const m = /^\/~(monitor|manager)(\/api\/.*)$/.exec(path)
  return m ? { which: m[1] as Which, path: m[2] } : null
}

/** Why a server answers nothing, as the app says it: `no_account`, `offline`, `keychain`… */
export interface Problem { error: string; message: string; address?: string }
let problems: Record<Which, Problem | null> = { monitor: null, manager: null }
const listeners = new Set<() => void>()
export const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l) } }
export const currentProblems = () => problems
function note(w: Which, p: Problem | null) {
  const was = problems[w]
  if (was?.error === p?.error && was?.message === p?.message) return
  problems = { ...problems, [w]: p }
  listeners.forEach((l) => l())
}

const reply = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } })

/** `fetch` for this page. `first` gives the cards shown before any are saved. */
export function transport(first: () => unknown) {
  return async (path: string, init: { method?: string; body?: unknown }): Promise<Response> => {
    const to = target(path)
    const method = init.method ?? "GET"
    if (!to) return reply({ error: "Not available in the app." }, 404)
    if ("home" in to) {
      if (method === "GET") return reply((await invoke("get_home")) ?? first())
      try { await invoke("save_home", { layout: JSON.parse(String(init.body)) }) } catch (e) { return reply({ error: String(e) }, 400) }
      return reply(null)
    }
    if (method !== "GET") return reply({ error: "The home page only reads." }, 405)
    try {
      const data = await invoke("server_get", { which: to.which, path: to.path })
      note(to.which, null)
      return reply(data)
    } catch (e) {
      const p = (typeof e === "object" && e ? e : { error: "other", message: String(e) }) as Problem
      // An answer the server refused (a 404, say) is the card's problem, not the server's.
      if (p.error !== "http") note(to.which, p)
      return reply({ error: p.message || p.error }, 502)
    }
  }
}
