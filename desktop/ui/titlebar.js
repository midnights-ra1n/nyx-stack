// The main window's title bar. The app pushes its state with nyxBar({...}); the buttons
// call the window directly (capabilities/titlebar.json grants this page alone).
const win = window.__TAURI__.window.getCurrentWindow()
const root = document.documentElement
if (/Mac/.test(navigator.platform)) root.classList.add("mac")

const LABELS = {
  fr: { Minimize: "Réduire", Maximize: "Agrandir", Restore: "Restaurer", Close: "Fermer", "Show or hide the sidebar": "Afficher ou masquer la barre latérale" },
}

document.getElementById("min").onclick = () => win.minimize()
document.getElementById("max").onclick = () => win.toggleMaximize()
document.getElementById("close").onclick = () => win.close()
document.getElementById("side").onclick = () => window.__TAURI__.core.invoke("nav", { to: "sidebar" })

// Light colours get dark text, by relative luminance.
function light(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.4
}

window.nyxBar = ({ title, color, maximized, focused, lang, sidebar, servers }) => {
  const side = document.getElementById("side")
  side.hidden = !servers
  side.setAttribute("aria-pressed", String(!!sidebar))
  document.getElementById("title").textContent = title || "Nyx"
  document.title = title || "Nyx"
  if (/^#[0-9a-f]{6}$/i.test(color)) {
    root.style.setProperty("--bar", color)
    root.classList.toggle("light", light(color))
  }
  root.classList.toggle("maximized", !!maximized)
  root.classList.toggle("blurred", focused === false)
  const t = (k) => (LABELS[lang] || {})[k] || k
  document.getElementById("min").setAttribute("aria-label", t("Minimize"))
  document.getElementById("max").setAttribute("aria-label", t(maximized ? "Restore" : "Maximize"))
  document.getElementById("close").setAttribute("aria-label", t("Close"))
  side.setAttribute("aria-label", t("Show or hide the sidebar"))
}

document.addEventListener("contextmenu", (e) => e.preventDefault())
