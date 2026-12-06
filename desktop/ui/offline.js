// The offline page of a server: looks again every 5 s while on screen, then opens the page.
const q = new URLSearchParams(location.search)
const which = q.get("which") === "manager" ? "manager" : "monitor"
const to = q.get("to") || "/"
let busy = false

async function look() {
  if (busy) return
  busy = true
  document.getElementById("retry").disabled = true
  try {
    const state = await invoke("server_state", { which })
    if (state !== "offline") return invoke("nav", { to: `${which}:${to}` })
    document.getElementById("when").textContent = say("Last try at {t}", { t: new Date().toLocaleTimeString(ui, { hour: "2-digit", minute: "2-digit", second: "2-digit" }) })
  } finally {
    busy = false
    document.getElementById("retry").disabled = false
  }
}

invoke("get_config").then((cfg) => {
  translate(cfg.ui)
  const name = say(which === "manager" ? "The manager" : "The monitor")
  document.title = say("{name} does not answer", { name })
  document.getElementById("title").textContent = document.title
  document.getElementById("address").textContent = cfg[which]
  document.getElementById("icon").append(icon("offline"))
  document.body.classList.add("ready")
  look()
})
document.getElementById("retry").addEventListener("click", look)
document.getElementById("home").addEventListener("click", () => invoke("nav", { to: "home" }))
setInterval(() => { if (document.visibilityState === "visible") look() }, 5000)
