import { KeyIcon, LockOpenIcon, TrashIcon } from "@heroicons/react/24/outline"
import { useState } from "react"
import { ask, Button, Empty, ErrorNote, IconButton, Input, Modal, Panel, Select, Table, Td } from "./components"
import { api, fmt, useApi } from "./lib"
import { t } from "./i18n"

const ROLES = [{ value: "admin", label: "Administrator" }, { value: "viewer", label: "Read only" }]

/** Who may sign in, and whether they can change anything. */
export function PeopleSettings() {
  const { data, reload } = useApi<any[]>("/api/accounts", { poll: false })
  const [f, setF] = useState({ email: "", password: "", role: "viewer" })
  const [reset, setReset] = useState<any>()
  const [error, setError] = useState("")
  const run = async (f: () => Promise<unknown>) => { setError(""); try { await f(); reload() } catch (e) { setError((e as Error).message) } }
  const add = (e: React.FormEvent) => { e.preventDefault(); run(async () => { await api("/api/accounts", { body: f }); setF({ email: "", password: "", role: "viewer" }) }) }
  const remove = async (a: any) => {
    if (await ask(t("Delete the account {email}? Its sessions, passkeys and API tokens stop working.", { email: a.email }), { action: "Delete", danger: true })) run(() => api(`/api/accounts/${a.id}`, { method: "DELETE" }))
  }
  const stopCode = async (a: any) => {
    if (await ask(t("Let {email} sign in with the password alone? For someone who lost their phone: they can set a new code up afterwards.", { email: a.email }), { action: "Stop asking" })) run(() => api(`/api/accounts/${a.id}`, { method: "PATCH", body: { totp: false } }))
  }
  return (
    <Panel title={t("Accounts")}>
      <div className="flex flex-col gap-4">
        <p className="text-fg2">{t("A read-only account sees the same pages and can change nothing. It never sees integrations, notification channels, keys or backups.")}</p>
        <ul className="divide-y divide-line">
          {data?.map((a) => (
            <li key={a.id} className="grid grid-cols-[minmax(0,1fr)_12rem_auto] items-center gap-3 py-2 max-sm:grid-cols-[minmax(0,1fr)_auto]">
              <span className="truncate">{a.email}{a.me && <span className="text-fg3"> · {t("you")}</span>}{a.totp && <span className="text-fg3"> · {t("code at sign-in")}</span>}</span>
              {a.me ? <span className="text-fg2">{t("Administrator")}</span> : <Select label="Role" value={a.role} options={ROLES} onChange={(e) => run(() => api(`/api/accounts/${a.id}`, { method: "PATCH", body: { role: e.target.value } }))} />}
              {!a.me && <span className="flex">
                {a.totp && <IconButton label={t("Stop asking {email} for a code", { email: a.email })} icon={LockOpenIcon} onClick={() => stopCode(a)} />}
                <IconButton label={t("Set a new password for {email}", { email: a.email })} icon={KeyIcon} onClick={() => setReset({ ...a, password: "" })} />
                <IconButton label={t("Delete {email}", { email: a.email })} icon={TrashIcon} onClick={() => remove(a)} />
              </span>}
            </li>
          ))}
        </ul>
        <form onSubmit={add} className="grid items-start gap-3 sm:grid-cols-[1fr_1fr_12rem]">
          <Input label="Email" type="email" required autoComplete="off" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} />
          <Input label="Password" type="password" required minLength={10} autoComplete="new-password" hint="At least 10 characters." value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} />
          <Select label="Role" value={f.role} options={ROLES} onChange={(e) => setF({ ...f, role: e.target.value })} />
          <div><Button type="submit">{t("Add account")}</Button></div>
        </form>
        <ErrorNote>{error}</ErrorNote>
      </div>
      {reset && (
        <Modal title={t("New password for {email}", { email: reset.email })} onClose={() => setReset(undefined)}>
          <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); run(() => api(`/api/accounts/${reset.id}`, { method: "PATCH", body: { password: reset.password } })); setReset(undefined) }}>
            <Input label="New password" type="password" required minLength={10} autoComplete="new-password" hint="At least 10 characters." value={reset.password} onChange={(e) => setReset({ ...reset, password: e.target.value })} />
            <div><Button variant="primary" type="submit">{t("Save")}</Button></div>
          </form>
        </Modal>
      )}
    </Panel>
  )
}

const ACTIONS: Record<string, string> = {
  "login": "Signed in", "login failed": "Sign-in refused", "POST /api/auth/password": "Changed their password",
  "POST /api/auth/totp/confirm": "Turned codes on at sign-in", "POST /api/auth/totp/off": "Turned codes off at sign-in",
  "POST /api/auth/passkey/register/finish": "Added a passkey", "DELETE /api/auth/passkeys/{id}": "Deleted a passkey",
  "POST /api/hosts/{id}/command": "Sent a command", "POST /api/hosts/update-all": "Updated every host", "POST /api/system/update": "Updated this server",
  "POST /api/tokens": "Created an API token", "DELETE /api/tokens/{id}": "Revoked an API token",
  "POST /api/accounts": "Added an account", "PATCH /api/accounts/{id}": "Changed an account", "DELETE /api/accounts/{id}": "Deleted an account",
  "PUT /api/settings/{key}": "Changed settings",
}
const VERBS: Record<string, string> = { POST: "Added", PATCH: "Changed", PUT: "Changed", DELETE: "Deleted" }

/** One line of the log in plain words. A route without words of its own shows as it is. */
export function auditText(r: { action: string; target: string }): [string, string] {
  if (ACTIONS[r.action]) return [ACTIONS[r.action], r.target]
  const [verb, route] = r.action.split(" ")
  return [VERBS[verb] ?? verb, r.target || (route ?? "").replace("/api/", "")]
}

/** Who changed what, newest first. */
export function AuditLog() {
  const [page, setPage] = useState(1)
  const { data } = useApi<{ items: any[]; totalItems: number }>(`/api/audit?page=${page}`, { poll: false })
  return (
    <Panel title={t("Audit log")} flush>
      <p className="px-5 pb-3 text-fg2">{t("Every change made here by an account or an API token, and every sign-in. Kept for 180 days.")}</p>
      {!data?.items.length ? <div className="px-5 pb-5"><Empty>{t("Nothing yet.")}</Empty></div> : (
        <Table head={["When", "Who", "What", "Detail"]}>
          {data.items.map((r) => {
            const [what, target] = auditText(r)
            return (
              <tr key={r.id}>
                <Td className="whitespace-nowrap text-fg2"><span title={new Date(r.created.replace(" ", "T")).toLocaleString()}>{fmt.ago(r.created)}</span></Td>
                <Td className="whitespace-nowrap">{r.who}{r.via === "token" && <span className="block text-xs text-fg3">{t("API token")}</span>}</Td>
                <Td>{t(what)}{target && <span className="block text-xs text-fg3">{target}</span>}</Td>
                <Td className="text-fg2">{r.detail}</Td>
              </tr>
            )
          })}
        </Table>
      )}
      {!!data && (page > 1 || data.totalItems > 100) && (
        <div className="flex gap-3 p-5">
          <Button disabled={page === 1} onClick={() => setPage(page - 1)}>{t("Newer")}</Button>
          <Button disabled={page * 100 >= data.totalItems} onClick={() => setPage(page + 1)}>{t("Older")}</Button>
        </div>
      )}
    </Panel>
  )
}
