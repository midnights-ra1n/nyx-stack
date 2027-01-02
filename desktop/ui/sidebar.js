// The sidebar of the main window. Pages are named `home`, `settings` or `monitor:/path`.
const ICON_OF = {
  "monitor:/": "overview", "monitor:/hosts": "hosts", "monitor:/hosts/new": "add", "monitor:/containers": "containers",
  "monitor:/services": "services", "monitor:/charts": "charts", "monitor:/map": "map", "monitor:/storage": "storage",
  "monitor:/alerts": "alerts", "monitor:/updates": "updates", "monitor:/logs": "logs", "monitor:/pages": "pages",
  "monitor:/settings": "settings",
  "manager:/": "overview", "manager:/hardware": "hardware", "manager:/virtual": "virtual", "manager:/racks": "racks",
  "manager:/ipam": "ipam", "manager:/map": "map", "manager:/dns": "dns", "manager:/work": "work",
  "manager:/planning": "planning", "manager:/journal": "journal", "manager:/settings": "settings",
  "monitor:/power": "power", "manager:/costs": "costs", "manager:/backups": "box", "manager:/gantt": "gantt", "manager:/calendar": "planning", "manager:/runbooks": "runbooks",
}
/** Pages that are tabs of an entry, as on the servers' own sidebars: they light that entry. */
const UNDER = {
  "monitor:/containers": "monitor:/hosts", "monitor:/storage": "monitor:/hosts", "monitor:/network": "monitor:/hosts",
  "monitor:/pages": "monitor:/services", "monitor:/pipelines": "monitor:/updates",
  "manager:/virtual": "manager:/hardware", "manager:/components": "manager:/hardware", "manager:/racks": "manager:/hardware",
  "manager:/discovery": "manager:/hardware", "manager:/labels": "manager:/hardware", "manager:/subscriptions": "manager:/costs",
  "manager:/dns": "manager:/ipam", "manager:/cabling": "manager:/map", "manager:/vpn": "manager:/map", "manager:/journal": "manager:/runbooks",
}
let state = { active: "", width: 232, zoom: 1, status: {} }
const WIDTH = { min: 180, max: 420, normal: 232 }

function item(to, label, iconName) {
  const b = el("button", "side-item", icon(iconName), el("span", "", label))
  b.type = "button"
  b.dataset.to = to
  b.addEventListener("click", () => invoke("nav", { to }))
  return el("li", "", b)
}

/** The entry on screen: the longest path that starts the page's, within its server. */
function mark() {
  const top = Object.keys(UNDER).find((k) => state.active === k || state.active.startsWith(k + "/"))
  const active = top ? UNDER[top] : state.active
  const [which, path = ""] = active.split(/:(.*)/s)
  let best = null
  for (const b of document.querySelectorAll(".side-item")) {
    const [w, p = ""] = b.dataset.to.split(/:(.*)/s)
    const hit = b.dataset.to === active || (w === which && p !== "/" && (path === p || path.startsWith(p + "/")))
    if (hit && (!best || b.dataset.to.length > best.dataset.to.length)) best = b
  }
  for (const b of document.querySelectorAll(".side-item")) {
    const on = b === best
    b.classList.toggle("on", on)
    if (on) b.setAttribute("aria-current", "page")
    else b.removeAttribute("aria-current")
  }
}

window.nyxSide = (s) => {
  state = s
  translate(s.lang)
  const top = document.getElementById("top")
  top.replaceChildren(item("home", say("Home"), "home"))
  const servers = document.getElementById("servers")
  servers.replaceChildren()
  for (const [which, title] of [["monitor", "Monitoring"], ["manager", "Manager"]]) {
    if (!s[which]) continue
    const list = el("ul", "side-list")
    for (const p of s[which]) {
      if (p.path === "/hosts/new") continue // An action, in the Monitoring menu.
      list.append(item(`${which}:${p.path}`, p.label, ICON_OF[`${which}:${p.path}`] || "overview"))
    }
    const head = el("h2", "", say(title))
    head.id = `h-${which}`
    list.setAttribute("aria-labelledby", head.id)
    servers.append(el("section", "side-group", el("div", "side-head", head, badge(which, s.status?.[which])), list))
  }
  document.getElementById("foot").replaceChildren(item("settings", say("Settings"), "prefs"))
  mark()
  const grip = document.getElementById("grip")
  grip.setAttribute("aria-valuemin", WIDTH.min)
  grip.setAttribute("aria-valuemax", WIDTH.max)
  grip.setAttribute("aria-valuenow", Math.round(s.width))
}

/** A server's state beside its name; a click looks again, or signs in again. */
function badge(which, st) {
  if (st === "online") return el("span", "side-state ok", say("Online"))
  if (st !== "offline" && st !== "signed_out") return null
  const b = el("button", `side-state ${st === "offline" ? "crit" : "warn"}`, say(st === "offline" ? "Offline" : "Signed out"))
  b.type = "button"
  b.title = say(st === "offline" ? "Does not answer. Click to try again." : "Signed out. Click to sign in again.")
  b.addEventListener("click", () => invoke("nav", { to: `retry:${which}` }))
  return b
}

// The grip. The sidebar starts at the window's left edge, so the pointer's x is its width,
// in the page's own pixels: times the zoom for the window's.
let flying = false
let next = null
function send(width, done) {
  next = { width: Math.round(width), done }
  if (flying) return
  flying = true
  const now = next
  next = null
  invoke("side_width", now).finally(() => {
    flying = false
    if (next) send(next.width, next.done)
  })
}
const grip = document.getElementById("grip")
let drag = null
grip.addEventListener("pointerdown", (e) => {
  grip.setPointerCapture(e.pointerId)
  drag = { x: e.clientX, width: state.width }
  document.body.classList.add("resizing")
})
grip.addEventListener("pointermove", (e) => { if (drag) send(drag.width + (e.clientX - drag.x) * state.zoom, false) })
const stop = (e) => {
  if (!drag) return
  send(drag.width + (e.clientX - drag.x) * state.zoom, true)
  drag = null
  document.body.classList.remove("resizing")
}
grip.addEventListener("pointerup", stop)
grip.addEventListener("pointercancel", stop)
grip.addEventListener("dblclick", () => send(WIDTH.normal, true))
grip.addEventListener("keydown", (e) => {
  const step = { ArrowLeft: -16, ArrowRight: 16 }[e.key]
  if (step) send(state.width + step, true)
  else if (e.key === "Home") send(WIDTH.normal, true)
  else return
  e.preventDefault()
})
