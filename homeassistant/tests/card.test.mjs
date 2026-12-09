// Renders the Nyx card and its editor with stand-ins for the browser: node homeassistant/tests/card.test.mjs
import fs from "fs"
globalThis.HTMLElement = class { attachShadow() { this.shadowRoot = { innerHTML: "", addEventListener() {} }; return this.shadowRoot } dispatchEvent(e) { this.sent = e } appendChild(c) { this.child = c } }
const defs = {}; globalThis.customElements = { get: () => undefined, define: (n, c) => (defs[n] = c) }; globalThis.window = globalThis
globalThis.CustomEvent = class { constructor(type, o) { this.type = type; this.detail = o.detail } }
globalThis.document = { createElement: (n) => (n === "ha-form" ? { addEventListener(_t, f) { this.fire = f } } : new defs[n]()) }
eval(fs.readFileSync(new URL("../custom_components/nyx/nyx-summary-card.js", import.meta.url), "utf8"))
const C = defs["nyx-summary-card"]
const ok = (c, m) => { if (!c) { console.error("FAIL", m); process.exitCode = 1 } }
const attrs = { hosts_online: 7, hosts_total: 8, hosts_offline: 3, offline: ["pve2", "nas", "<b>x</b>"], alerts: 7, alerts_crit: 1, problems: [{ severity: "crit", message: "disk <sda> failing" }], hosts_to_update: 2, hosts_updating: 0, probes_total: 12, probes_down: 0, down: [], containers_running: 24, containers_total: 25, availability_7d: 99.981, url: "http://nyx" }
const hass = { language: "fr", states: { "sensor.nyx_lab_status": { state: "crit", last_updated: "1", attributes: attrs } } }
const c = new C(); c.setConfig({}); c.hass = hass
let h = c.shadowRoot.innerHTML
ok(h.includes("Problèmes critiques en cours") && h.includes("7 alertes ouvertes · 1 critiques"), "banner")
ok(h.includes("pve2, nas +1 hors ligne") && h.includes("&#60;sda&#62;") && h.includes("+6 de plus"), "tiles/problems")
ok(!h.includes('class="pill'), "no pill with banner"); ok(!h.includes("Conteneurs"), "containers off by default")
ok(C.getStubConfig(hass).entity === "sensor.nyx_lab_status", "stub")
c.setConfig({ title: "", show: ["banner"] }); h = c.shadowRoot.innerHTML
ok(h.includes("Problèmes critiques") && !h.includes(`class="tiles"`) && !h.includes(`class="head"`), "banner only")
c.setConfig({ show: ["containers", "availability"] }); h = c.shadowRoot.innerHTML
ok(h.includes("1 arrêtés") && h.includes("99.98") && h.includes('class="pill crit"') && !h.includes(">Hôtes<"), "picked tiles")
hass.states["sensor.nyx_lab_status"] = { state: "ok", last_updated: "3", attributes: { ...attrs, alerts: 0, alerts_crit: 0 } }
c.setConfig({}); h = c.shadowRoot.innerHTML; ok(h.includes("Tous les systèmes sont opérationnels") && h.includes("Vérifié par Nyx"), "ok banner")
hass.states["sensor.nyx_lab_status"] = { state: "unavailable", last_updated: "2", attributes: { url: "http://nyx" } }
c.hass = hass; ok(c.shadowRoot.innerHTML.includes("Nyx injoignable"), "unavailable")
const ed = C.getConfigElement(); ed.hass = hass; ed.setConfig({ entity: "sensor.nyx_lab_status" })
ok(ed.child.schema[2].selector.select.options.length === 9 && ed.child.data.show.includes("banner") && ed.child.computeLabel({ name: "banner" }) === "Grand bandeau d'état", "editor")
ed.child.fire({ detail: { value: { show: ["banner"] } } }); ok(ed.sent.type === "config-changed" && ed.sent.detail.config.show[0] === "banner", "editor event")
console.log(process.exitCode ? "card FAILED" : "card ok")
