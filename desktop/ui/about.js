// The about window: the app, the system it runs on, and each server's version.
const OS = { macos: "macOS", windows: "Windows", linux: "Linux" }
const STATE = { unset: "Not set", signed_out: "Signed out", unreachable: "Unreachable" }
let details = ""

function row(list, { dot, name, sub, value }) {
  const li = document.createElement("li")
  if (dot !== undefined) {
    const d = document.createElement("span")
    d.className = `dot ${dot}`
    li.append(d)
  }
  const n = document.createElement("span")
  n.className = "name"
  n.textContent = name
  if (sub) {
    const s = document.createElement("small")
    s.textContent = sub
    n.append(s)
  }
  const v = document.createElement("span")
  v.className = "value"
  v.textContent = value
  li.append(n, v)
  list.append(li)
}

function render(info) {
  document.querySelector("#version").textContent = say("Version {v}", { v: info.version })
  document.querySelector("#channel").textContent = say(info.channel === "beta" ? "Beta channel" : "Stable channel")
  const servers = document.querySelector("#servers")
  servers.replaceChildren()
  for (const s of info.servers ?? []) {
    row(servers, {
      dot: s.state === "ok" ? "ok" : s.state === "unset" ? "" : "warn",
      name: say(s.role === "manager" ? "Manager" : "Monitoring"),
      sub: s.address || null,
      value: s.version ?? (s.state === "ok" ? "—" : say(STATE[s.state] ?? s.state)),
    })
  }
  const other = (info.servers ?? []).some((s) => s.version && s.version !== info.version)
  const mismatch = document.querySelector("#mismatch")
  mismatch.hidden = !other
  mismatch.textContent = say("A server runs another version than this app ({v}). Update one or the other if a page looks incomplete.", { v: info.version })

  if (!info.os) return
  const facts = document.querySelector("#facts")
  facts.replaceChildren()
  const system = `${OS[info.os] ?? info.os} · ${info.arch}`
  row(facts, { name: "Nyx", value: info.version })
  row(facts, { name: say("System"), value: system })
  row(facts, { name: "Tauri", value: info.tauri })
  if (info.webview) row(facts, { name: "WebView", value: info.webview })
  details = [
    `Nyx desktop ${info.version} (${info.channel})`,
    `${system}, Tauri ${info.tauri}, WebView ${info.webview || "?"}`,
    ...(info.servers ?? []).map((s) => `${s.role}: ${s.version ?? s.state}`),
  ].join("\n")
}

for (const b of document.querySelectorAll("[data-link]")) {
  b.addEventListener("click", () => invoke("open_about_link", { id: b.dataset.link }))
}

document.querySelector("#check").addEventListener("click", () => checkUpdate(document.querySelector(".status"), document.querySelector("#install")))

document.querySelector("#copy").addEventListener("click", async (e) => {
  try {
    await navigator.clipboard.writeText(details)
  } catch {
    // Older WebKitGTK refuses the async clipboard on a custom scheme.
    const area = document.createElement("textarea")
    area.value = details
    document.body.append(area)
    area.select()
    document.execCommand("copy")
    area.remove()
  }
  e.target.textContent = say("Copied")
  setTimeout(() => { e.target.textContent = say("Copy the details") }, 1600)
})

// The app's facts come first; the servers answer within a few seconds.
invoke("get_config").then((cfg) => {
  translate(cfg.ui)
  render({ version: cfg.version, channel: cfg.update_channel, servers: [], os: "", arch: "", tauri: "" })
  intro()
  invoke("about_info").then(render)
})
