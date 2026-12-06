// The settings page, and the setup assistant (`?setup`): the same fields, one step at a time.
// The only pages with IPC are the bundled ones: see capabilities/default.json.
const form = document.querySelector("form")
const error = document.querySelector(".error")
const FIELDS = ["monitor", "manager", "monitor_email", "manager_email", "notify", "min_severity", "lang", "tray_icon", "titlebar_color", "autostart", "start_hidden", "close_to_tray", "update_channel", "auto_update"]
const wizard = new URLSearchParams(location.search).has("setup")
const sections = [...document.querySelectorAll("section[data-step]")]
const TOTAL = sections.length
let step = 1
let reached = 1

const fail = (err) => { error.textContent = String(err); error.hidden = false }

/** "Saved", beside the button, for a few seconds. */
let savedTimer = 0
function showSaved() {
  const note = document.querySelector("#saved")
  note.textContent = say("Saved.")
  clearTimeout(savedTimer)
  savedTimer = setTimeout(() => { note.textContent = "" }, 4000)
}

/** Shows step `n`; `dir` (1 or -1) slides it in from that side. */
function go(n, dir = 0) {
  step = n
  reached = Math.max(reached, n)
  error.hidden = true
  document.body.classList.remove("intro")
  for (const s of sections) {
    const on = Number(s.dataset.step) === n
    s.classList.toggle("current", on)
    s.classList.remove("from-next", "from-prev")
    if (on && dir) {
      void s.offsetWidth // Restart the animation when a class comes back.
      s.classList.add(dir > 0 ? "from-next" : "from-prev")
    }
  }
  document.querySelector(".steps").dataset.at = n
  for (const li of document.querySelectorAll(".steps li")) {
    const i = Number(li.querySelector("button").dataset.go)
    li.classList.toggle("done", i < n)
    li.classList.toggle("current", i === n)
    li.querySelector("button").disabled = i > reached
    if (i === n) li.setAttribute("aria-current", "step")
    else li.removeAttribute("aria-current")
  }
  labels()
  if (dir) sections[n - 1].querySelector("input, select")?.focus({ preventScroll: true })
}

/** The texts that change with the step, set again after a change of language. */
function labels() {
  document.querySelector("#prev").style.visibility = step === 1 ? "hidden" : "visible"
  document.querySelector("#next").textContent = say(step === TOTAL ? "Finish" : "Next")
  document.querySelector(".count").textContent = say("Step {n} of {total}", { n: step, total: TOTAL })
}

document.querySelector("#prev").addEventListener("click", () => go(step - 1, -1))
for (const b of document.querySelectorAll("[data-go]")) {
  b.addEventListener("click", () => {
    const n = Number(b.dataset.go)
    if (n !== step) go(n, n > step ? 1 : -1)
  })
}

// The menu's "Check for updates…" and the notification of a new version land here.
function atUpdate() {
  if (location.hash !== "#update" || wizard) return
  document.querySelector("#update").scrollIntoView()
  checkUpdate(document.querySelector(".status"), document.querySelector("#install"))
}
addEventListener("hashchange", atUpdate)
document.querySelector("#check").addEventListener("click", () => checkUpdate(document.querySelector(".status"), document.querySelector("#install")))

// The web interface's background, as chrome.rs has it.
document.querySelector("#color-reset").addEventListener("click", () => { form.elements.titlebar_color.value = "#141a22" })

/** The accounts typed in: an empty password keeps the saved one. */
const accounts = () => Object.fromEntries(["monitor", "manager"].map((w) => [w, { email: form.elements[`${w}_email`].value.trim(), password: form.elements[`${w}_password`].value }]))

/** Each server's account, tried now so a typo is caught on the step it belongs to. */
async function tryAccounts() {
  for (const which of ["monitor", "manager"]) {
    const a = accounts()[which]
    if (a.password && !a.email) throw say("{name}: enter the email of the account.", { name: say(which === "monitor" ? "Monitor" : "Manager") })
    const address = await invoke("test_account", { address: form.elements[which].value, email: a.email, password: a.password })
      .catch((e) => { throw `${say(which === "monitor" ? "Monitor" : "Manager")} : ${e}` })
    form.elements[which].value = address
  }
}

const values = () => Object.fromEntries(FIELDS.map((k) => {
  const el = form.elements[k]
  return [k, el.type === "checkbox" ? el.checked : el.value]
}))

invoke("get_config").then((cfg) => {
  document.body.classList.toggle("wizard", wizard)
  translate(cfg.ui)
  document.title = say(wizard ? "Welcome to Nyx" : "Nyx settings")
  document.querySelector(".version").textContent = cfg.version
  for (const k of FIELDS) {
    const el = form.elements[k]
    if (el.type === "checkbox") el.checked = cfg[k]
    else el.value = cfg[k] ?? ""
  }
  for (const which of ["monitor", "manager"]) {
    const saved = cfg[`${which}_saved`]
    const show = (on) => {
      document.querySelector(`.server[data-which=${which}] .saved`).hidden = !on
      form.elements[`${which}_password`].placeholder = on ? "••••••••" : ""
    }
    show(saved)
    // A new address drops the old one's account: the password is asked again.
    form.elements[which].addEventListener("input", () => show(saved && form.elements[which].value.trim() === cfg[which]))
  }
  if (wizard) {
    go(1)
    intro()
  } else {
    document.body.classList.add("ready")
  }
  if (location.hash === "#update") atUpdate()
  else form.elements.monitor.focus({ preventScroll: true })
})

form.addEventListener("submit", async (e) => {
  e.preventDefault()
  // Saving may wait for the system's keychain prompt: one save at a time.
  const button = e.submitter || document.querySelector("#save")
  if (button.disabled) return
  error.hidden = true
  button.disabled = true
  try {
    if (wizard && step === 1) {
      // Checked here, so a typo is caught on its own step rather than at the end.
      const [monitor, manager] = await invoke("check_servers", { monitor: form.elements.monitor.value, manager: form.elements.manager.value })
      form.elements.monitor.value = monitor
      form.elements.manager.value = manager
      await tryAccounts()
    }
    if (wizard && step < TOTAL) return go(step + 1, 1)
    await invoke("save_config", { cfg: values(), accounts: accounts() })
    for (const which of ["monitor", "manager"]) form.elements[`${which}_password`].value = ""
    // Still on screen: show the language just chosen.
    translate((await invoke("get_config")).ui)
    if (wizard) labels()
    else showSaved()
  } catch (err) {
    fail(err)
  } finally {
    button.disabled = false
  }
})

// The language is a choice of step 3: the assistant shows it at once.
form.elements.lang.addEventListener("change", async () => {
  if (!wizard) return
  const lang = form.elements.lang.value
  translate(lang === "auto" ? (await invoke("get_config")).system_ui : lang)
  labels()
})
