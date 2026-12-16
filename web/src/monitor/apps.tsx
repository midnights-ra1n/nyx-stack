import { TrashIcon } from "@heroicons/react/24/outline"
import { useState } from "react"
import { Button, Check, ErrorNote, IconButton, Input, Mono, Panel, Select, Status, TextArea } from "../ui/components"
import { api, useApi } from "../ui/lib"
import { t } from "../ui/i18n"

/** What each kind asks for. The monitor knows how to read them: see crates/nyx-monitor/src/apps.rs. */
type Need = "url" | "token" | "user" | "password"
interface Kind { value: string; label: string; group: string; needs: Need[]; url: string; hint: string }

export const KINDS: Kind[] = [
  { value: "adguard", label: "AdGuard Home", group: "DNS", needs: ["url", "user", "password"], url: "http://192.168.1.2:3000", hint: "The user and password you sign in with." },
  { value: "pihole", label: "Pi-hole 6", group: "DNS", needs: ["url", "password"], url: "http://192.168.1.2", hint: "The web password, or an app password from Settings > Web interface / API. Empty when Pi-hole has none." },
  { value: "technitium", label: "Technitium DNS", group: "DNS", needs: ["url", "token"], url: "http://192.168.1.2:5380", hint: "An API token, from the user menu > Create API Token." },
  { value: "sonarr", label: "Sonarr", group: "Downloads", needs: ["url", "token"], url: "http://192.168.1.20:8989", hint: "The API key, under Settings > General." },
  { value: "radarr", label: "Radarr", group: "Downloads", needs: ["url", "token"], url: "http://192.168.1.20:7878", hint: "The API key, under Settings > General." },
  { value: "lidarr", label: "Lidarr", group: "Downloads", needs: ["url", "token"], url: "http://192.168.1.20:8686", hint: "The API key, under Settings > General." },
  { value: "prowlarr", label: "Prowlarr", group: "Downloads", needs: ["url", "token"], url: "http://192.168.1.20:9696", hint: "The API key, under Settings > General." },
  { value: "jellyfin", label: "Jellyfin", group: "Media", needs: ["url", "token"], url: "http://192.168.1.30:8096", hint: "An API key, from Dashboard > API Keys." },
  { value: "plex", label: "Plex", group: "Media", needs: ["url", "token"], url: "http://192.168.1.30:32400", hint: "Your X-Plex-Token: see Plex's article Finding an authentication token." },
  { value: "immich", label: "Immich", group: "Media", needs: ["url", "token"], url: "http://192.168.1.30:2283", hint: "An API key of an administrator, from Account Settings > API Keys." },
  { value: "nextcloud", label: "Nextcloud", group: "Files", needs: ["url", "user", "password"], url: "https://cloud.example.com", hint: "An administrator and an app password, from Personal settings > Security." },
  { value: "paperless", label: "Paperless-ngx", group: "Files", needs: ["url", "token"], url: "http://192.168.1.40:8000", hint: "Your API token, from My Profile." },
  { value: "pbs", label: "Proxmox Backup Server", group: "Backups", needs: ["url", "token"], url: "https://192.168.1.50:8007", hint: "An API token with the Audit role, written user@pbs!name:secret." },
  { value: "healthchecks", label: "Healthchecks", group: "Backups", needs: ["url", "token"], url: "https://healthchecks.io", hint: "A read-only API key of the project, from its Settings. Empty address: healthchecks.io." },
  { value: "tailscale", label: "Tailscale", group: "Network", needs: ["token"], url: "", hint: "An API access token, from the admin console > Settings > Keys." },
  { value: "prometheus", label: "Any Prometheus exporter", group: "Other", needs: ["url", "token", "user", "password"], url: "http://192.168.1.60:9100/metrics", hint: "Uptime Kuma, Traefik, Caddy, CrowdSec, Home Assistant, node_exporter, Netdata… Nyx relays every figure with an nyx_app label. A token is sent as a bearer; a user signs in with the password instead." },
  { value: "json", label: "Any JSON API", group: "Other", needs: ["url", "token", "user", "password"], url: "http://192.168.1.60/api/status", hint: "Nyx reads the figures you list. A token is sent as a bearer; a user signs in with the password instead." },
]

interface App { name: string; kind: string; url?: string; token?: string; user?: string; password?: string; insecure?: boolean; fields?: string }
interface Read { name: string; error: string; ms: number; series: number; values: { metric: string; labels: Record<string, string>; value: number }[] }

/** What the last read gave, in a line. */
function readLine(r: Read | undefined) {
  if (!r) return t("Not read yet.")
  if (r.series) return t("{n} series relayed in {ms} ms.", { n: r.series, ms: r.ms })
  return r.values.map((v) => `${v.metric.replace("nyx_app_", "")}${Object.values(v.labels).map((l) => ` ${l}`).join("")}: ${v.value}`).join(" · ") || t("Answered, without any figure Nyx knows.")
}

export function Apps() {
  const { data, reload } = useApi("/api/settings/apps", { poll: false })
  const reads = useApi<Read[]>("/api/integrations/apps", { every: 60_000 })
  const [apps, setApps] = useState<App[]>()
  const [note, setNote] = useState("")
  const list: App[] = apps ?? data?.list ?? []
  const edit = (i: number, change: Partial<App>) => setApps(list.map((a, j) => (j === i ? { ...a, ...change } : a)))
  const save = async () => {
    setNote("Saving and reading…")
    try { await api("/api/settings/apps", { method: "PUT", body: { list } }); setApps(undefined); setNote("Saved."); reload(); reads.reload() } catch (e) { setNote((e as Error).message) }
  }
  return (
    <Panel title={t("Apps")} badge={<Status level={list.length ? "ok" : "off"} label={t("{n} apps", { n: list.length })} />}>
      <div className="flex flex-col gap-4">
        <p className="text-fg2">{t("Reads your apps through their API once a minute and serves their figures at /metrics, for Grafana and VictoriaMetrics. Nothing is written to disk. Secrets are encrypted when saved.")}</p>
        {list.map((a, i) => {
          const kind = KINDS.find((k) => k.value === a.kind) ?? KINDS[0]
          const r = reads.data?.find((x) => x.name === a.name)
          return (
            <fieldset key={i} className="flex flex-col gap-3 rounded-box border border-line p-5">
              <legend className="px-1 text-[13px] font-medium text-fg2">{a.name || t("New app")}</legend>
              <div className="grid grid-cols-[1fr_1fr_auto] items-end gap-2 max-sm:grid-cols-1">
                <Input label="Name" value={a.name} onChange={(e) => edit(i, { name: e.target.value })} />
                <Select label="Kind" value={kind.value} options={KINDS.map((k) => ({ value: k.value, label: k.label, raw: k.group !== "Other", group: k.group }))} onChange={(e) => edit(i, { kind: e.target.value })} />
                <IconButton label={t("Remove {name}", { name: a.name || t("app") })} icon={TrashIcon} onClick={() => setApps(list.filter((_, j) => j !== i))} />
              </div>
              <p className="text-[13px] text-fg3">{t(kind.hint)}</p>
              <div className="grid grid-cols-2 gap-2 max-sm:grid-cols-1">
                {kind.needs.includes("url") && <Input label="Address" className="font-mono" placeholder={kind.url} value={a.url ?? ""} onChange={(e) => edit(i, { url: e.target.value })} />}
                {kind.needs.includes("token") && <Input label="Token or API key" type="password" autoComplete="off" value={a.token ?? ""} onChange={(e) => edit(i, { token: e.target.value })} />}
                {kind.needs.includes("user") && <Input label="User" autoComplete="off" value={a.user ?? ""} onChange={(e) => edit(i, { user: e.target.value })} />}
                {kind.needs.includes("password") && <Input label="Password" type="password" autoComplete="off" value={a.password ?? ""} onChange={(e) => edit(i, { password: e.target.value })} />}
              </div>
              {kind.value === "json" && <TextArea label="Figures" placeholder={"temperature = /data/temp\nusers = /stats/users"} value={a.fields ?? ""} onChange={(e) => edit(i, { fields: e.target.value })} hint={t("One per line: a name, =, then the JSON pointer of a number. Served as nyx_app_value with a field label.")} />}
              {kind.needs.includes("url") && <Check label={t("Accept a self-signed certificate")} checked={!!a.insecure} onChange={(e) => edit(i, { insecure: e.target.checked })} />}
              {r?.error ? <ErrorNote>{r.error}</ErrorNote> : <p className="text-[13px] text-fg2"><Mono>{readLine(r)}</Mono></p>}
            </fieldset>
          )
        })}
        <div><Button onClick={() => setApps([...list, { name: "", kind: "adguard" }])}>{t("Add an app")}</Button></div>
        <div className="flex items-center gap-3"><Button onClick={save}>{t("Save apps")}</Button><span className="text-[13px] text-fg2" role="status">{note}</span></div>
      </div>
    </Panel>
  )
}
