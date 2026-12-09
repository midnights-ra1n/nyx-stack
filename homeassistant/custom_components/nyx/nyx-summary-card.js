// The Nyx card: the lab at a glance, from the summary the integration reads every few
// minutes. Served by the integration and loaded in every dashboard: add it with
// "type: custom:nyx-summary-card". It reads one entity, the "Lab status" sensor, which
// carries the whole summary; it is found on its own when left out. What it shows is ticked
// in its editor, or listed under `show`.

const WORDS = {
  en: {
    ok: "Healthy", warn: "Needs attention", crit: "Critical", unavailable: "Nyx cannot be reached",
    bannerOk: "All systems operational", bannerWarn: "Ongoing issues", bannerCrit: "Critical issues ongoing",
    openAlerts: "open alerts", openAlert: "open alert", checked: "Checked by Nyx",
    hosts: "Hosts", alerts: "Alerts", updates: "Updates", services: "Services",
    allOnline: "all online", offline: "offline", critical: "critical", none: "none",
    upToDate: "up to date", toUpdate: "to update", updating: "updating", allUp: "all up", down: "down", stopped: "stopped", allRunning: "all running",
    clear: "Nothing to look at: everything runs.", more: "more", containers: "Containers",
    availability: "Availability", sevenDays: "over 7 days", open: "Open Nyx", noEntity: "Add the Nyx integration first: no Lab status sensor found.",
    entity: "Lab status sensor", title: "Title (empty: no header)", show: "Show",
    banner: "Large state banner", problems: "Problems to look at", link: "Link to Nyx",
  },
  fr: {
    ok: "Sain", warn: "À surveiller", crit: "Critique", unavailable: "Nyx injoignable",
    bannerOk: "Tous les systèmes sont opérationnels", bannerWarn: "Problèmes en cours", bannerCrit: "Problèmes critiques en cours",
    openAlerts: "alertes ouvertes", openAlert: "alerte ouverte", checked: "Vérifié par Nyx",
    hosts: "Hôtes", alerts: "Alertes", updates: "Mises à jour", services: "Services",
    allOnline: "tous en ligne", offline: "hors ligne", critical: "critiques", none: "aucune",
    upToDate: "à jour", toUpdate: "à mettre à jour", updating: "en cours", allUp: "tous en ligne", down: "en panne", stopped: "arrêtés", allRunning: "tous actifs",
    clear: "Rien à signaler : tout tourne.", more: "de plus", containers: "Conteneurs",
    availability: "Disponibilité", sevenDays: "sur 7 jours", open: "Ouvrir Nyx", noEntity: "Ajoutez d'abord l'intégration Nyx : aucun capteur État du homelab trouvé.",
    entity: "Capteur État du homelab", title: "Titre (vide : pas d'en-tête)", show: "Afficher",
    banner: "Grand bandeau d'état", problems: "Problèmes à regarder", link: "Lien vers Nyx",
  },
}
const words = (hass) => WORDS[(hass?.language || "en").slice(0, 2)] || WORDS.en

// Everything the card can show, in the order it shows it.
const PARTS = ["banner", "hosts", "alerts", "updates", "services", "containers", "availability", "problems", "link"]
const TILES = ["hosts", "alerts", "updates", "services", "containers", "availability"]
const DEFAULT_SHOW = ["banner", "hosts", "alerts", "updates", "services", "problems", "link"]

const MARK = `<svg viewBox="0 0 64 64" aria-hidden="true"><rect width="64" height="64" rx="18" fill="#0e1319"/><path d="M10 36 H21 L27 19 L35 47 L40 32 H46" fill="none" stroke="#e38b4f" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/><circle cx="55" cy="32" r="3.5" fill="#e38b4f"/></svg>`
const BANNER_ICON = { ok: "mdi:check-circle", warn: "mdi:alert", crit: "mdi:alert-octagon", off: "mdi:lan-disconnect" }

const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

// The status sensor is the one whose attributes hold the summary; unavailable, it has none, so
// its usual id is tried too.
const findEntity = (hass) =>
  Object.keys(hass.states).find((id) => id.startsWith("sensor.") && "probes_total" in hass.states[id].attributes && "hosts_total" in hass.states[id].attributes) ??
  (hass.states["sensor.nyx_lab_status"] ? "sensor.nyx_lab_status" : undefined)

class NyxSummaryCard extends HTMLElement {
  setConfig(config) {
    this._config = { title: "Homelab", show: DEFAULT_SHOW, ...config }
    this._key = null
    if (this._hass) this.hass = this._hass
  }

  static getStubConfig(hass) {
    return { entity: findEntity(hass) ?? "sensor.nyx_lab_status" }
  }

  static getConfigElement() {
    return document.createElement("nyx-summary-card-editor")
  }

  getCardSize() {
    const show = this._config?.show ?? DEFAULT_SHOW
    return 1 + (show.includes("banner") ? 2 : 0) + (TILES.some((t) => show.includes(t)) ? 2 : 0) + (show.includes("problems") ? 3 : 0)
  }

  getGridOptions() {
    return { columns: 12, min_columns: 3, rows: "auto" }
  }

  set hass(hass) {
    this._hass = hass
    const id = this._config.entity || this._id || findEntity(hass)
    const st = id ? hass.states[id] : undefined
    // Home Assistant sets hass on every state change in the house: draw only when ours moved.
    const key = st ? `${st.state}|${st.last_updated}|${hass.language}` : `none|${hass.language}`
    if (key === this._key) return
    this._key = key
    this._id = id
    if (!this.shadowRoot) {
      this.attachShadow({ mode: "open" })
      this.shadowRoot.addEventListener("click", (e) => {
        if (e.target.closest("a") || !this._id) return
        this.dispatchEvent(new CustomEvent("hass-more-info", { detail: { entityId: this._id }, bubbles: true, composed: true }))
      })
    }
    const w = words(hass)
    this.shadowRoot.innerHTML = `<style>${STYLE}</style><ha-card>${st ? this._body(st, w) : `<div class="empty">${esc(w.noEntity)}</div>`}</ha-card>`
  }

  _body(st, w) {
    const a = st.attributes
    const show = new Set(this._config.show)
    const off = st.state === "unavailable" || st.state === "unknown"
    const status = off ? "off" : st.state
    const n = (v) => (typeof v === "number" ? v : "–")
    const names = (list, total) => {
      const shown = (list || []).slice(0, 2).join(", ")
      return total > 2 ? `${shown} +${total - 2}` : shown
    }
    const stopped = (a.containers_total ?? 0) - (a.containers_running ?? 0)
    const tiles = {
      hosts: {
        icon: "mdi:server", label: w.hosts, value: `${n(a.hosts_online)}<small>/${n(a.hosts_total)}</small>`,
        hint: a.hosts_offline ? `${names(a.offline, a.hosts_offline)} ${w.offline}` : w.allOnline, level: a.hosts_offline ? "warn" : "ok",
      },
      alerts: {
        icon: "mdi:bell-outline", label: w.alerts, value: n(a.alerts),
        hint: a.alerts_crit ? `${a.alerts_crit} ${w.critical}` : a.alerts ? "" : w.none, level: a.alerts_crit ? "crit" : a.alerts ? "warn" : "ok",
      },
      updates: {
        icon: "mdi:package-up", label: w.updates, value: n(a.hosts_to_update),
        hint: a.hosts_updating ? `${a.hosts_updating} ${w.updating}` : a.hosts_to_update ? w.toUpdate : w.upToDate, level: a.hosts_to_update ? "info" : "ok",
      },
      services: {
        icon: "mdi:web-check", label: w.services, value: `${n((a.probes_total ?? 0) - (a.probes_down ?? 0))}<small>/${n(a.probes_total)}</small>`,
        hint: a.probes_down ? `${names(a.down, a.probes_down)} ${w.down}` : w.allUp, level: a.probes_down ? "crit" : "ok",
      },
      containers: {
        icon: "mdi:docker", label: w.containers, value: `${n(a.containers_running)}<small>/${n(a.containers_total)}</small>`,
        hint: stopped > 0 ? `${stopped} ${w.stopped}` : w.allRunning, level: stopped > 0 ? "warn" : "ok",
      },
      availability: {
        icon: "mdi:chart-timeline-variant", label: w.availability, value: typeof a.availability_7d === "number" ? `${a.availability_7d.toFixed(2)}<small> %</small>` : "–",
        hint: w.sevenDays, level: typeof a.availability_7d === "number" && a.availability_7d < 99 ? "warn" : "ok",
      },
    }
    const out = []
    if (this._config.title) {
      out.push(`<div class="head"><span class="mark">${MARK}</span><span class="title">${esc(this._config.title)}</span>${
        show.has("banner") ? "" : `<span class="pill ${status}"><i></i>${esc(off ? w.unavailable : w[status] || status)}</span>`}</div>`)
    }
    if (show.has("banner")) {
      const big = off ? w.unavailable : { ok: w.bannerOk, warn: w.bannerWarn, crit: w.bannerCrit }[status] ?? status
      const sub = off ? "" : a.alerts ? `${a.alerts} ${a.alerts === 1 ? w.openAlert : w.openAlerts}${a.alerts_crit ? ` · ${a.alerts_crit} ${w.critical}` : ""}` : w.checked
      out.push(`<div class="banner ${status}" role="status"><ha-icon icon="${BANNER_ICON[status] ?? BANNER_ICON.warn}"></ha-icon><div><div class="big">${esc(big)}</div>${sub ? `<div class="sub">${esc(sub)}</div>` : ""}</div></div>`)
    }
    const shown = TILES.filter((k) => show.has(k))
    if (shown.length) {
      out.push(`<div class="tiles">${shown
        .map((k) => tiles[k])
        .map((t) => `<div class="tile ${off ? "" : t.level}"><div class="label"><ha-icon icon="${t.icon}"></ha-icon>${esc(t.label)}</div><div class="value">${off ? "–" : t.value}</div><div class="hint">${off ? "" : esc(t.hint)}</div></div>`)
        .join("")}</div>`)
    }
    if (show.has("problems") && !off) {
      const problems = a.problems || []
      const extra = (a.alerts ?? 0) - problems.length
      out.push(`<div class="list">${problems.length
        ? `<ul>${problems.map((p) => `<li class="${esc(p.severity)}"><i></i><span>${esc(p.message)}</span></li>`).join("")}${extra > 0 ? `<li class="more">+${extra} ${w.more}</li>` : ""}</ul>`
        : `<p class="clear"><ha-icon icon="mdi:check-circle-outline"></ha-icon>${esc(w.clear)}</p>`}</div>`)
    }
    if (show.has("link") && a.url) {
      out.push(`<div class="foot"><a href="${esc(a.url)}" target="_blank" rel="noreferrer">${esc(w.open)}<ha-icon icon="mdi:open-in-new"></ha-icon></a></div>`)
    }
    return out.join("")
  }
}

// The card's editor: Home Assistant's own form, so picking what shows is a few ticks.
class NyxSummaryCardEditor extends HTMLElement {
  setConfig(config) {
    this._config = config
    this._render()
  }

  set hass(hass) {
    this._hass = hass
    this._render()
  }

  _render() {
    if (!this._hass || !this._config) return
    const w = words(this._hass)
    if (!this._form) {
      this._form = document.createElement("ha-form")
      this._form.addEventListener("value-changed", (e) => {
        this.dispatchEvent(new CustomEvent("config-changed", { detail: { config: e.detail.value }, bubbles: true, composed: true }))
      })
      this.appendChild(this._form)
    }
    this._form.hass = this._hass
    this._form.computeLabel = (s) => w[s.name] ?? s.name
    this._form.schema = [
      { name: "entity", selector: { entity: { domain: "sensor" } } },
      { name: "title", selector: { text: {} } },
      { name: "show", selector: { select: { multiple: true, mode: "list", options: PARTS.map((p) => ({ value: p, label: w[p] })) } } },
    ]
    this._form.data = { title: "Homelab", show: DEFAULT_SHOW, ...this._config }
  }
}

const STYLE = `
  ha-card { padding: 16px; cursor: pointer; display: flex; flex-direction: column; gap: 12px;
    --ok: var(--success-color, #43a047); --warn: var(--warning-color, #ffa600); --crit: var(--error-color, #db4437); --info: var(--info-color, #039be5); }
  .head { display: flex; align-items: center; gap: 10px; }
  .mark svg { width: 28px; height: 28px; display: block; }
  .title { font-size: 1.15em; font-weight: 500; flex: 1; color: var(--primary-text-color); }
  .pill { display: inline-flex; align-items: center; gap: 6px; padding: 4px 10px; border-radius: 999px; font-size: .85em; font-weight: 500;
    color: var(--c); background: color-mix(in srgb, var(--c) 14%, transparent); }
  .pill i, li i { width: 8px; height: 8px; border-radius: 50%; background: var(--c); flex: none; }
  .ok { --c: var(--ok); } .warn { --c: var(--warn); } .crit { --c: var(--crit); } .info { --c: var(--info); } .off { --c: var(--disabled-text-color, #999); }
  .banner { display: flex; align-items: center; gap: 14px; padding: 18px 20px; border-radius: 16px;
    background: color-mix(in srgb, var(--c) 22%, var(--card-background-color, transparent)); border: 1px solid color-mix(in srgb, var(--c) 45%, transparent); }
  .banner ha-icon { color: var(--c); --mdc-icon-size: 32px; flex: none; }
  /* Blinks on and off on issues, twice as fast on critical ones, as in Nyx itself. */
  .banner.warn ha-icon { animation: flash 1.2s steps(1, end) infinite; }
  .banner.crit ha-icon { animation: flash .6s steps(1, end) infinite; }
  @keyframes flash { 50% { opacity: 0; } }
  @media (prefers-reduced-motion: reduce) { .banner ha-icon { animation: none; } }
  .banner .big { font-size: 1.3em; font-weight: 600; line-height: 1.25; color: var(--primary-text-color); }
  .banner .sub { margin-top: 2px; font-size: .88em; color: var(--secondary-text-color); }
  .tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(110px, 1fr)); gap: 8px; }
  .tile { padding: 10px 12px; border-radius: 12px; background: var(--secondary-background-color); min-width: 0; }
  .tile.warn, .tile.crit, .tile.info { background: color-mix(in srgb, var(--c) 10%, var(--secondary-background-color)); }
  .label { display: flex; align-items: center; gap: 6px; color: var(--secondary-text-color); font-size: .85em; white-space: nowrap; overflow: hidden; }
  .label ha-icon { --mdc-icon-size: 16px; flex: none; }
  .tile.warn .label ha-icon, .tile.crit .label ha-icon, .tile.info .label ha-icon { color: var(--c); }
  .value { font-size: 1.7em; font-weight: 600; line-height: 1.3; color: var(--primary-text-color); font-variant-numeric: tabular-nums; white-space: nowrap; }
  .value small { font-size: .55em; font-weight: 500; color: var(--secondary-text-color); }
  .hint { font-size: .8em; color: var(--secondary-text-color); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-height: 1.2em; }
  .tile.crit .hint, .tile.warn .hint { color: var(--c); }
  ul { list-style: none; margin: 0; padding: 0; }
  li { display: flex; align-items: center; gap: 10px; padding: 7px 0; border-top: 1px solid var(--divider-color); font-size: .92em; color: var(--primary-text-color); }
  li:first-child { border-top: none; }
  li span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  li.more { color: var(--secondary-text-color); padding-left: 18px; }
  .clear { display: flex; align-items: center; gap: 8px; margin: 0; color: var(--secondary-text-color); font-size: .92em; }
  .clear ha-icon { color: var(--ok); --mdc-icon-size: 18px; }
  .foot { display: flex; justify-content: flex-end; padding-top: 10px; border-top: 1px solid var(--divider-color); font-size: .85em; }
  a { display: inline-flex; align-items: center; gap: 4px; color: var(--primary-color); text-decoration: none; }
  a ha-icon { --mdc-icon-size: 14px; }
  .empty { color: var(--secondary-text-color); }
`

if (!customElements.get("nyx-summary-card")) {
  customElements.define("nyx-summary-card", NyxSummaryCard)
  customElements.define("nyx-summary-card-editor", NyxSummaryCardEditor)
  window.customCards = window.customCards || []
  window.customCards.push({
    type: "nyx-summary-card",
    name: "Nyx",
    description: "The homelab at a glance: its state, hosts, alerts, updates and services from Nyx.",
    preview: true,
  })
}
