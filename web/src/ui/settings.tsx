import { TrashIcon } from "./icons"
import { type ReactNode, useState } from "react"
import { Button, Check, Copy, Empty, ErrorNote, type Icon, IconButton, Input, Mono, Panel, Select, Status } from "./components"
import { AppearanceSettings } from "./appearance"
import { api, download, fmt, useApi } from "./lib"
import { PageHeader } from "./shell"
import { t, tn, tx } from "./i18n"
export { AppearanceSettings }
export { NotificationSettings } from "./notify"

export function PasskeySettings() {
  const { data: status } = useApi("/api/auth/status", { poll: false })
  const list = useApi<any[]>(status?.passkeys ? "/api/auth/passkeys" : null, { poll: false })
  const [name, setName] = useState("")
  const [error, setError] = useState("")
  const add = async () => {
    setError("")
    try {
      const options = await api("/api/auth/passkey/register/start", { method: "POST" })
      const publicKey = (PublicKeyCredential as any).parseCreationOptionsFromJSON(options.publicKey)
      const cred = (await navigator.credentials.create({ publicKey })) as any
      await api("/api/auth/passkey/register/finish", { body: { name, credential: cred.toJSON() } })
      setName(""); list.reload()
    } catch (e) { setError((e as Error).message) }
  }
  return (
    <Panel title={t("Passkeys")}>
      {!status?.passkeys ? <Empty>{t("Passkeys need HTTPS. Set an https:// NYX_PUBLIC_URL.")}</Empty> : (
        <div className="flex flex-col gap-4">
          {list.data?.map((k) => (
            <div key={k.id} className="flex items-center justify-between">
              <span>{k.name || "Passkey"} <span className="text-[13px] text-fg3">· {fmt.ago(k.created)}</span></span>
              <IconButton label="Delete passkey" icon={TrashIcon} onClick={async () => { await api(`/api/auth/passkeys/${k.id}`, { method: "DELETE" }); list.reload() }} />
            </div>
          ))}
          <div className="flex items-end gap-3">
            <div className="flex-1"><Input label="Name" value={name} onChange={(e) => setName(e.target.value)} placeholder={t("Laptop")} /></div>
            <Button onClick={add} disabled={!name}>{t("Add passkey")}</Button>
          </div>
          <ErrorNote>{error}</ErrorNote>
        </div>
      )}
    </Panel>
  )
}

/** A code after the password, for who has no HTTPS hence no passkey, or wants both. */
export function CodeSettings() {
  const { data, reload } = useApi("/api/auth/totp", { poll: false })
  const [setup, setSetup] = useState<{ secret: string; svg: string }>()
  const [code, setCode] = useState("")
  const [codes, setCodes] = useState<string[]>()
  const [password, setPassword] = useState("")
  const [error, setError] = useState("")
  const run = async (f: () => Promise<unknown>) => { setError(""); try { await f() } catch (e) { setError((e as Error).message) } }
  const start = () => run(async () => { setCodes(undefined); setSetup(await api("/api/auth/totp/start", { body: { password } })); setPassword("") })
  const confirm = () => run(async () => { setCodes((await api("/api/auth/totp/confirm", { body: { code } })).codes); setSetup(undefined); setCode(""); reload() })
  const off = () => run(async () => { await api("/api/auth/totp/off", { body: { password } }); setPassword(""); setCodes(undefined); reload() })
  if (!data) return null
  return (
    <Panel title={t("Code at sign-in")} badge={<Status level={data.on ? "ok" : "off"} label={data.on ? "On" : "Off"} />}>
      <div className="flex flex-col gap-4">
        <p className="text-fg2">{t("After the password, Nyx asks for the six digits of an authenticator app such as Aegis, 2FAS or Bitwarden. A passkey signs in without one, and API tokens are not concerned.")}</p>
        {codes && (
          <div className="flex flex-col gap-2">
            <p className="text-warn">{t("Keep these recovery codes somewhere safe: each one signs in once without the phone, and they are not shown again.")}</p>
            <Copy text={codes.join("\n")} />
          </div>
        )}
        {data.on ? (
          <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); off() }}>
            {!codes && <p className="text-[13px] text-fg3">{t("Recovery codes left: {n}", { n: data.recovery })}</p>}
            <Input label="Current password" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
            <div><Button type="submit">{t("Stop asking for a code")}</Button></div>
          </form>
        ) : setup ? (
          <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); confirm() }}>
            <p className="text-fg2">{t("Scan this with the app, or type the key in it. Then enter the code it shows.")}</p>
            <img className="size-52 rounded-box" alt={t("QR code of the key")} src={`data:image/svg+xml,${encodeURIComponent(setup.svg)}`} />
            <Copy text={setup.secret} />
            <Input label="Code" autoComplete="one-time-code" inputMode="numeric" required value={code} onChange={(e) => setCode(e.target.value)} />
            <div><Button variant="primary" type="submit">{t("Turn on")}</Button></div>
          </form>
        ) : (
          <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); start() }}>
            <Input label="Current password" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
            <div><Button type="submit">{t("Set up a code")}</Button></div>
          </form>
        )}
        <ErrorNote>{error}</ErrorNote>
      </div>
    </Panel>
  )
}

export function McpSettings() {
  const { data: status } = useApi("/api/auth/status", { poll: false })
  const tokens = useApi("/api/c/mcp_tokens?sort=name", { poll: false })
  const [name, setName] = useState("")
  const [created, setCreated] = useState<{ token: string; url: string }>()
  // The relay key is in the fragment of the link Settings gives to signed-in users.
  const relay = status?.relay?.link ? { url: status.relay.url, key: status.relay.link.split("#relay=")[1] } : undefined
  const [error, setError] = useState("")
  const add = async () => {
    setError("")
    try { setCreated(await api("/api/mcp/tokens", { body: { name } })); setName(""); tokens.reload() } catch (e) { setError((e as Error).message) }
  }
  return (
    <Panel title={t("MCP server")}>
      {!status?.https && !relay ? <Empty>{t("MCP is served over HTTPS only. Set an https:// NYX_PUBLIC_URL, or link the Cloudflare relay.")}</Empty> : (
        <div className="flex flex-col gap-4">
          {status.https && <p className="text-fg2">{t("Connect Claude, ChatGPT, Codex or any MCP client to")} <Mono>{status.public_url}/mcp</Mono> {t("with a bearer token. Tools are read-only.")}</p>}
          {relay && <p className="text-fg2">{t("Through the Cloudflare relay, run")} <Mono>{"nyx-mcp"}</Mono> {t("on your computer: it seals each call, so Cloudflare cannot read your infrastructure. It works with any client that starts local MCP servers, such as Claude Desktop, Claude Code or Codex.")}</p>}
          {tokens.data?.items.map((tok: any) => (
            <div key={tok.id} className="flex items-center justify-between">
              <span>{tok.name} <span className="text-[13px] text-fg3">· {t("used {ago}", { ago: fmt.ago(tok.last_used) })}</span></span>
              <IconButton label="Revoke token" icon={TrashIcon} onClick={async () => { await api(`/api/c/mcp_tokens/${tok.id}`, { method: "DELETE" }); tokens.reload() }} />
            </div>
          ))}
          <div className="flex items-end gap-3">
            <div className="flex-1"><Input label="Client name" value={name} onChange={(e) => setName(e.target.value)} placeholder={t("Claude")} /></div>
            <Button onClick={add} disabled={!name}>{t("Create token")}</Button>
          </div>
          {created && (
            <div className="flex flex-col gap-2">
              <p className="text-fg2">{t("Copy this token now, it will not be shown again.")}</p>
              <Copy text={created.token} />
              {status.https && <p className="text-[13px] text-fg3">{t("For clients that only accept a URL:")} <Mono>{created.url}/{created.token}</Mono></p>}
              {relay && <>
                <p className="text-fg2">{t("Claude Code, through the relay:")}</p>
                <Copy text={`claude mcp add nyx -e NYX_URL=${relay.url} -e NYX_RELAY_KEY=${relay.key} -e NYX_MCP_TOKEN=${created.token} -- nyx-mcp`} />
                <p className="text-fg2">{t("Claude Desktop and other clients, in their MCP configuration:")}</p>
                <Copy text={JSON.stringify({ mcpServers: { nyx: { command: "nyx-mcp", env: { NYX_URL: relay.url, NYX_RELAY_KEY: relay.key, NYX_MCP_TOKEN: created.token } } } }, null, 2)} />
              </>}
            </div>
          )}
          <ErrorNote>{error}</ErrorNote>
        </div>
      )}
    </Panel>
  )
}

/** Personal API tokens, for scripts and other apps (docs/api.md). */
export function ApiTokenSettings() {
  const { data: status } = useApi("/api/auth/status", { poll: false })
  const tokens = useApi<any[]>("/api/tokens", { poll: false })
  const [name, setName] = useState("")
  const [scope, setScope] = useState("read")
  const [days, setDays] = useState("90")
  const [created, setCreated] = useState<string>()
  const [error, setError] = useState("")
  const add = async () => {
    setError("")
    try { setCreated((await api("/api/tokens", { body: { name, scope, days: Number(days) } })).token); setName(""); tokens.reload() } catch (e) { setError((e as Error).message) }
  }
  const revoke = async (id: string) => { await api(`/api/tokens/${id}`, { method: "DELETE" }); tokens.reload() }
  return (
    <Panel title={t("API tokens")}>
      <div className="flex flex-col gap-4">
        <p className="text-fg2">{t("For scripts and other apps: send")} <Mono>{"Authorization: Bearer <token>"}</Mono> {t("to this server's API. A token acts as your account, but never reaches settings, backups, keys or other tokens. The API is described at")} <Mono>{`${status?.public_url ?? ""}/api/openapi.json`}</Mono>.</p>
        {status && !status.https && <p className="text-[13px] text-warn">{t("This server is on plain HTTP: anyone on the network can read a token in transit. Use HTTPS before giving one to another app.")}</p>}
        {tokens.data?.map((tok) => (
          <div key={tok.id} className="flex items-center justify-between gap-3">
            <span className="min-w-0">{tok.name} <Mono>{tok.hint}</Mono>
              <span className="text-[13px] text-fg3"> · {tok.scope === "write" ? t("Read and write") : t("Read only")} · {tok.expires ? t("expires {date}", { date: fmt.date(tok.expires) }) : t("never expires")} · {tok.last_used ? t("used {ago}", { ago: fmt.ago(tok.last_used) }) : t("never used")}</span>
            </span>
            <IconButton label="Revoke token" icon={TrashIcon} onClick={() => revoke(tok.id)} />
          </div>
        ))}
        <div className="grid items-end gap-3 sm:grid-cols-[1fr_auto_auto_auto]">
          <Input label="Name" value={name} onChange={(e) => setName(e.target.value)} placeholder={t("Home Assistant, a script…")} maxLength={80} />
          <Select label="Access" value={scope} onChange={(e) => setScope(e.target.value)} options={[{ value: "read", label: t("Read only") }, { value: "write", label: t("Read and write") }]} />
          <Select label="Expires" value={days} onChange={(e) => setDays(e.target.value)} options={[{ value: "30", label: t("In 30 days") }, { value: "90", label: t("In 90 days") }, { value: "365", label: t("In a year") }, { value: "0", label: t("Never") }]} />
          <Button onClick={add} disabled={!name.trim()}>{t("Create token")}</Button>
        </div>
        {created && (
          <div className="flex flex-col gap-2">
            <p className="text-fg2">{t("Copy this token now, it will not be shown again.")}</p>
            <Copy text={created} />
          </div>
        )}
        <ErrorNote>{error}</ErrorNote>
      </div>
    </Panel>
  )
}

/** Small JSON-backed settings form. */
export function SettingForm({ title, setting, fields, needs, wide, children }: { wide?: boolean; title: string; setting: string; fields: { key: string; label: string; type?: string; hint?: string; options?: { value: string; label: string }[] }[]; needs?: string[]; children?: ReactNode }) {
  const { data, reload } = useApi(`/api/settings/${setting}`, { poll: false })
  const [form, setForm] = useState<any>()
  const [note, setNote] = useState("")
  const value = form ?? data ?? {}
  const save = async () => {
    try { await api(`/api/settings/${setting}`, { method: "PUT", body: { ...data, ...value } }); setNote("Saved."); reload() } catch (e) { setNote((e as Error).message) }
  }
  return (
    <Panel title={title} badge={needs && data && <Status level={needs.every((k) => data[k]) ? "ok" : "off"} label={needs.every((k) => data[k]) ? "Configured" : "Not configured"} />}>
      <div className={wide ? "grid items-start gap-4 min-[1200px]:grid-cols-2 min-[2400px]:grid-cols-6 [&>label]:col-span-full" : "flex flex-col gap-4"}>
        {children}
        {fields.map((f) => f.type === "checkbox"
          ? <Check key={f.key} label={f.label} hint={f.hint} checked={!!value[f.key]} onChange={(e) => setForm({ ...value, [f.key]: e.target.checked })} />
          : f.type === "select"
          ? <Select key={f.key} label={f.label} hint={f.hint} value={String(value[f.key] ?? "")} onChange={(e) => setForm({ ...value, [f.key]: e.target.value })} options={f.options ?? []} />
          : <Input key={f.key} label={f.label} hint={f.hint} type={f.type ?? "text"} value={value[f.key] ?? ""} onChange={(e) => setForm({ ...value, [f.key]: f.type === "number" ? Number(e.target.value) : e.target.value })} />)}
        <div className="col-span-full flex items-center gap-3"><Button onClick={save}>{t("Save")}</Button><span className="text-[13px] text-fg2">{note}</span></div>
      </div>
    </Panel>
  )
}

/** Where the Console buttons lead, and who signs in there. */
export function ProxmoxSettings() {
  const [note, setNote] = useState("")
  const test = async () => {
    setNote("Checking…")
    try { const r = await api("/api/proxmox/test", { method: "POST" }); setNote(t("Connected to Proxmox VE {version}.", { version: r.version })) } catch (e) { setNote((e as Error).message) }
  }
  return (
    <>
      <SettingForm title={t("Proxmox console")} setting="proxmox" needs={["url"]} fields={[
        { key: "url", label: "Proxmox URL", hint: "For example https://pve.lan:8006. Adds a noVNC console button." },
        { key: "user", label: "User", hint: "With its realm, for example root@pam." },
        { key: "password", label: "Password", type: "password", hint: "Opens the console already signed in, when Nyx and Proxmox share a domain such as nyx.home.lan and pve.home.lan. Elsewhere, Proxmox asks you to sign in." },
        { key: "token", label: "API token", type: "password", hint: "Instead of a password: user@realm!name=secret. A token checks the connection but cannot sign a browser in. Prefer a dedicated user with the PVEVMConsole role over root." },
        { key: "insecure", label: "Accept a self-signed certificate", type: "checkbox", hint: "Proxmox uses one until you install your own. This only applies to the calls Nyx makes." },
      ]} />
      <Panel title={t("Check Proxmox")}><div className="flex items-center gap-3"><Button onClick={test}>{t("Test the connection")}</Button><span className="text-[13px] text-fg2" role="status">{note}</span></div></Panel>
    </>
  )
}

type Step = { time: string; state: "run" | "ok" | "fail"; text: string }
type UpdateLog = { version: string; steps: Step[] }

/** What update.sh did, one line per step; the last one says how it ended. */
function UpdateSteps({ steps }: { steps: Step[] }) {
  return (
    <ol className="flex flex-col gap-1 text-[13px]">
      {steps.map((s, i) => (
        <li key={i} className="flex gap-3">
          <span className="shrink-0 text-fg3 tabular-nums">{new Date(s.time).toLocaleTimeString()}</span>
          <span className={`min-w-0 break-words ${s.state === "fail" ? "text-crit" : s.state === "ok" ? "text-ok" : "text-fg2"}`}>{tn(s.text)}</span>
        </li>
      ))}
    </ol>
  )
}

/** GitHub is only contacted when the user presses Check. */
export function SystemUpdates({ agents }: { agents?: boolean }) {
  const { data } = useApi("/api/system/version", { poll: false })
  const { data: channel, reload } = useApi("/api/settings/updates", { poll: false })
  const { data: last } = useApi<UpdateLog>(data?.managed ? "/api/system/update" : null, { poll: false })
  const [latest, setLatest] = useState<{ latest: string; available: boolean }>()
  const [note, setNote] = useState("")
  const [run, setRun] = useState<{ steps: Step[]; text: string }>()
  const setBeta = async (beta: boolean) => {
    try { await api("/api/settings/updates", { method: "PUT", body: { beta } }); setLatest(undefined); reload() } catch (e) { setNote((e as Error).message) }
  }
  const check = async () => { try { setLatest(await api("/api/system/check", { method: "POST" })); setNote("") } catch (e) { setNote((e as Error).message) } }
  const update = async () => {
    let requested: string
    try { ({ requested } = await api("/api/system/update", { body: { tag: latest!.latest } })) } catch (e) { return setNote((e as Error).message) }
    setNote("")
    let steps: Step[] = []
    setRun({ steps, text: "Waiting for the updater…" })
    for (let i = 0; i < 300; i++) {
      await new Promise((r) => setTimeout(r, 2000))
      const now = await api<UpdateLog>("/api/system/update").catch(() => null)
      // Steps of earlier updates are older than this request.
      if (now) steps = now.steps.filter((s) => s.time >= requested)
      const end = steps.at(-1)?.state
      if (end === "fail") return setRun({ steps, text: "The update did not go through. The last step says why." })
      // Updaters before 1.1.0 write no steps: the new version is all there is to see.
      if (now && now.version !== data?.version && (end === "ok" || !steps.length)) {
        setRun({ steps, text: t("Updated to {version}. Reloading…", { version: now.version }) })
        return setTimeout(() => location.reload(), 3000)
      }
      setRun({ steps, text: now ? "Updating…" : "Restarting…" })
    }
    setRun(undefined)
    setNote("The update did not finish. Run journalctl -u nyx-update on the server to see why.")
  }
  const past = last?.steps ?? []
  const end = past.at(-1)
  return (
    <Panel title={t("Software updates")}>
      <div className="flex flex-col gap-3">
        <p className="text-fg2">{t("Version {version}.", { version: data?.version ?? "—" })} {t(data?.managed ? "Installed from packages." : "Pull a new image to update a Docker install.")}</p>
        {data?.managed && <Check label="Include beta versions" checked={!!channel?.beta} onChange={(e) => setBeta(e.target.checked)} />}
        {data?.managed && agents && <p className="text-[13px] text-fg3">{t("Agents follow this server: they update to the version it ships.")}</p>}
        {data?.managed && <p className="text-[13px] text-fg3">{t("Before installing, the updater checks the database and the free space, then saves each database to /var/backups/nyx.")}</p>}
        {latest && <p>{latest.available ? t("{version} is available.", { version: latest.latest }) : t("You are up to date.")}</p>}
        {run && <div className="flex flex-col gap-2"><UpdateSteps steps={run.steps} /><p role="status" className="text-fg2">{t(run.text)}</p></div>}
        {!run && end && (
          <details>
            <summary className="cursor-pointer text-[13px] text-fg2">{t("Last update, {when}: {what}", { when: new Date(end.time).toLocaleString(), what: tn(end.text) })}</summary>
            <div className="mt-2"><UpdateSteps steps={past} /></div>
          </details>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <Button onClick={check}>{t("Check on GitHub")}</Button>
          {latest?.available && data?.managed && <Button variant="primary" disabled={!!run} onClick={update}>{t("Update to {version}", { version: latest.latest })}</Button>}
          <span className="text-[13px] text-fg2">{tn(note)}</span>
        </div>
      </div>
    </Panel>
  )
}

export function AboutPanel() {
  const { data: status } = useApi("/api/auth/status", { poll: false })
  const { data: system } = useApi("/api/system/version", { poll: false })
  const rows: [string, ReactNode][] = [
    ["Version", system?.version ?? "—"],
    ["Installed with", system ? (system.managed ? "Packages" : "Docker or by hand") : "—"],
    ["Public URL", <Mono key="url">{status?.public_url ?? "—"}</Mono>],
    ["HTTPS", status?.https ? "On: passkeys and MCP are available" : "Off: passkeys and MCP need an https:// NYX_PUBLIC_URL"],
    ["Database", status?.shared_database ? "Shared nyx-db" : "Local to this server"],
    ["Cloudflare relay", status?.relay ? <span key="relay"><Status level={status.relay.connected ? "ok" : "crit"} label={status.relay.connected ? "Linked" : "Not linked"} /> <Mono>{status.relay.url}</Mono></span> : "Off"],
  ]
  const link = status?.relay?.link
  return (
    <Panel title={t("This server")}>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-6 gap-y-2">
        {rows.map(([k, v]) => <div key={k} className="contents"><dt className="text-fg2">{t(k)}</dt><dd className="break-words">{tx(v)}</dd></div>)}
      </dl>
      {link && <div className="mt-4 flex flex-col gap-2">
        <p className="text-fg2">{t("Open this link once on each device that should reach this server through Cloudflare. The relay key is in the part after #, which the browser keeps to itself: Cloudflare only ever sees encrypted traffic.")}</p>
        <Copy text={link} />
        <p className="text-warn">{t("Anyone with this link can reach the sign-in page. Share it like a password.")}</p>
      </div>}
    </Panel>
  )
}

export function AccountSettings() {
  const { data: status } = useApi("/api/auth/status", { poll: false })
  const [current, setCurrent] = useState("")
  const [password, setPassword] = useState("")
  const [note, setNote] = useState("")
  const [error, setError] = useState("")
  const save = async (e: React.FormEvent) => {
    e.preventDefault()
    setError(""); setNote("")
    try {
      await api("/api/auth/password", { body: { current, password } })
      setCurrent(""); setPassword(""); setNote("Password changed.")
    } catch (err) { setError((err as Error).message) }
  }
  return (
    <Panel title={t("Account")}>
      <form className="flex flex-col gap-4" onSubmit={save}>
        <p className="text-fg2">{t("Signed in as")} <Mono>{status?.email ?? "—"}</Mono>.{status?.shared_database ? " This account is shared with the other server." : ""}</p>
        <Input label="Current password" type="password" autoComplete="current-password" required value={current} onChange={(e) => setCurrent(e.target.value)} />
        <Input label="New password" type="password" autoComplete="new-password" required minLength={10} value={password} onChange={(e) => setPassword(e.target.value)} hint="At least 10 characters. Other browsers stay signed in for up to 7 days." />
        <ErrorNote>{error}</ErrorNote>
        <div className="flex items-center gap-3"><Button type="submit">{t("Change password")}</Button><span className="text-[13px] text-fg2">{note}</span></div>
      </form>
    </Panel>
  )
}

/** Restoring happens on a new install, while creating its first account. */
export function BackupSettings() {
  const [history, setHistory] = useState(true)
  const [error, setError] = useState("")
  return (
    <>
    <Panel title={t("Backup")}>
      <div className="flex flex-col gap-3">
        <p className="text-fg2">{t("One file with everything this server knows: hosts with their agent tokens and keys, probes, integrations, notification channels, pages and settings. Accounts are not in it.")}</p>
        <p className="text-fg2">{t("To restore, install a new server with the same public URL and pick the file when creating the account. Agents reconnect on their own.")}</p>
        <p className="text-warn">{t("The file holds secrets such as agent keys, SSH keys and integration passwords. Keep it somewhere safe.")}</p>
        <Check label="Include metrics history" hint="Charts, uptime and past events. Makes the file much larger." checked={history} onChange={(e) => setHistory(e.target.checked)} />
        <div><Button variant="primary" onClick={() => { setError(""); download(`/api/backup?history=${history}`).catch((e) => setError(e.message)) }}>{t("Download backup")}</Button></div>
        <ErrorNote>{error}</ErrorNote>
      </div>
    </Panel>
    <AutoBackup />
    </>
  )
}

const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]
const BACKUP_DEFAULTS = { enabled: false, schedule: "daily", hour: 3, day: 1, keep: 14, history: false, target: "folder", folder: "", url: "", region: "", bucket: "", prefix: "", access_key: "", secret_key: "", user: "", password: "" }

/** The same file, made by the server itself and put away. */
function AutoBackup() {
  const { data, reload } = useApi("/api/backup/auto", { poll: false })
  const [form, setForm] = useState<typeof BACKUP_DEFAULTS>()
  const [note, setNote] = useState("")
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  if (!data) return null
  // A server never set up answers with empty fields: the defaults stand in for them.
  const f = form ?? (data.target ? { ...BACKUP_DEFAULTS, ...data } : BACKUP_DEFAULTS)
  const set = (part: Partial<typeof BACKUP_DEFAULTS>) => setForm({ ...f, ...part })
  const text = (key: keyof typeof BACKUP_DEFAULTS, label: string, more: object = {}) => <Input label={label} value={String(f[key])} onChange={(e) => set({ [key]: e.target.value })} {...more} />
  const save = async (now: boolean) => {
    setError(""); setNote(""); setBusy(true)
    try {
      await api("/api/backup/auto", { method: "PUT", body: f })
      if (now) await api("/api/backup/auto/run", { method: "POST" })
      setForm(undefined); setNote(now ? "Backup made." : "Saved.")
    } catch (e) { setError((e as Error).message) }
    setBusy(false); reload()
  }
  const s = data.state
  return (
    <Panel title={t("Automatic backups")} badge={data.enabled && s.tried ? <Status level={s.error ? "crit" : "ok"} label={s.error ? "Failing" : "Up to date"} /> : undefined}>
      <div className="flex flex-col gap-4">
        <p className="text-fg2">{t("The same file, made on its own and kept elsewhere. Deleting something by mistake, or losing this machine, is then undone from the last one. If it fails, a State notification says so.")}</p>
        <Check label="Back up automatically" checked={f.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
        <div className="grid gap-4 sm:grid-cols-2">
          <Select label="How often" value={f.schedule} onChange={(e) => set({ schedule: e.target.value })} options={[{ value: "daily", label: "Every day" }, { value: "weekly", label: "Every week" }, { value: "monthly", label: "Every month" }]} />
          <Input label="Hour" type="number" min={0} max={23} value={f.hour} onChange={(e) => set({ hour: Number(e.target.value) })} />
          {f.schedule === "weekly" && <Select label="Day" value={String(f.day)} onChange={(e) => set({ day: Number(e.target.value) })} options={WEEKDAYS.map((d, i) => ({ value: String(i + 1), label: d }))} />}
          {f.schedule === "monthly" && <Input label="Day of month" type="number" min={1} max={28} value={f.day} onChange={(e) => set({ day: Number(e.target.value) })} />}
          <Input label="Backups to keep" type="number" min={1} max={365} value={f.keep} onChange={(e) => set({ keep: Number(e.target.value) })} hint="Older ones are deleted. Other files there are never touched." />
          <Select label="Destination" value={f.target} onChange={(e) => set({ target: e.target.value })} options={[{ value: "folder", label: "A folder of this server" }, { value: "s3", label: "S3 storage" }, { value: "webdav", label: "Nextcloud or WebDAV" }]} />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          {f.target === "folder" && <div className="sm:col-span-2">{text("folder", "Folder", { placeholder: "/mnt/nas/nyx", hint: "Empty: backups, in the data folder. On the same disk, it does not survive the loss of that disk. With Docker or the packages, another folder must first be opened to the server: see the documentation." })}</div>}
          {f.target === "s3" && <>
            {text("url", "S3 address", { placeholder: "https://s3.example.org", hint: "MinIO, Garage, Backblaze, Scaleway, AWS… without the bucket. Plain HTTP only works on a private network." })}
            {text("bucket", "Bucket")}
            {text("region", "Region", { placeholder: "us-east-1" })}
            {text("prefix", "Folder in the bucket", { placeholder: "nyx" })}
            {text("access_key", "Access key", { autoComplete: "off" })}
            {text("secret_key", "Secret key", { type: "password", autoComplete: "off" })}
          </>}
          {f.target === "webdav" && <>
            <div className="sm:col-span-2">{text("url", "Address of the folder", { placeholder: "https://cloud.example.org/remote.php/dav/files/me/nyx", hint: "In Nextcloud: Files settings, WebDAV, then the name of a folder. It is made when missing." })}</div>
            {text("user", "User", { autoComplete: "off" })}
            {text("password", "Password", { type: "password", autoComplete: "off", hint: "In Nextcloud, make an app password in the security settings." })}
          </>}
        </div>
        <Check label="Include metrics history" hint="Charts, uptime and past events. Makes the file much larger." checked={f.history} onChange={(e) => set({ history: e.target.checked })} />
        {s.last > 0 && <p className="text-[13px] text-fg2">{t("Last backup {ago}: {file}, {size}", { ago: fmt.ago(new Date(s.last * 1000).toISOString()), file: s.file, size: fmt.bytes(s.size) })}</p>}
        {s.error && <p className="text-[13px] text-crit">{s.error}</p>}
        <ErrorNote>{error}</ErrorNote>
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="primary" disabled={busy} onClick={() => save(false)}>{t("Save")}</Button>
          <Button disabled={busy} onClick={() => save(true)}>{t("Save and back up now")}</Button>
          <span role="status" className="text-[13px] text-fg2">{busy ? t("Under way…") : t(note)}</span>
        </div>
      </div>
    </Panel>
  )
}

export interface SettingsSection { id: string; label: string; icon: Icon; description: string; body: ReactNode }

/** A read-only account has its own look, password and passkeys to set; the rest would be refused. */
const viewerSections = (sections: SettingsSection[]): SettingsSection[] => sections.filter((s) => s.id === "general" || s.id === "security")
  .map((s) => (s.id === "general" ? { ...s, description: "This server, and its look on this device.", body: <><AboutPanel /><AppearanceSettings /></> } : { ...s, description: "Your account is read only.", body: <><AccountSettings /><PasskeySettings /><CodeSettings /></> }))

/** One section at a time. The address keeps it, so a reload or a link lands on the same one. */
export function SettingsPage({ sections: all }: { sections: SettingsSection[] }) {
  const { data: status } = useApi("/api/auth/status", { poll: false })
  const sections = status?.role === "viewer" ? viewerSections(all) : all
  const [id, setId] = useState(location.hash.slice(1))
  const shown = sections.find((s) => s.id === id) ?? sections[0]
  const open = (next: string) => { setId(next); history.replaceState(null, "", `#${next}`) }
  return (
    <>
      <PageHeader title={t("Settings")} actions={<SignOut />} />
      <div className="grid items-start gap-8 lg:grid-cols-[216px_minmax(0,1fr)]">
        <nav aria-label={t("Settings sections")} className="flex gap-1 lg:sticky lg:top-6 lg:flex-col max-lg:overflow-x-auto">
          {sections.map((s) => {
            const I = s.icon
            return <button key={s.id} type="button" aria-current={s === shown ? "page" : undefined} onClick={() => open(s.id)} className={`flex h-9 max-sm:h-11 shrink-0 items-center gap-3 rounded-control px-3 text-left whitespace-nowrap ${s === shown ? "bg-raised text-fg [&>svg]:text-accent" : "text-fg2 hover:bg-raised hover:text-fg"}`}><I className="size-5" aria-hidden />{t(s.label)}</button>
          })}
        </nav>
        <div className="grid max-w-4xl min-w-0 grid-cols-1 items-start gap-4 min-[1900px]:max-w-none min-[1900px]:grid-cols-2 min-[3000px]:grid-cols-3">
          <div className="col-span-full">
            <h2 className="text-lg font-medium">{t(shown.label)}</h2>
            <p className="text-[13px] text-fg2">{t(shown.description)}</p>
          </div>
          {shown.body}
        </div>
      </div>
    </>
  )
}

export function SignOut() {
  return <Button onClick={async () => { await api("/api/auth/logout", { method: "POST" }); location.href = "/" }}>{t("Sign out")}</Button>
}
