import { PencilIcon, PlusIcon, TrashIcon } from "@heroicons/react/24/outline"
import { useState } from "react"
import { Button, Check, IconButton, Input, Modal, Select, Status, TextArea, ask } from "../ui/components"
import { t } from "../ui/i18n"
import { changedFiles, changeRepo, extraComps, newRepoFile, type NewRepo, othersOf, pasted, removeRepo, type Repo, type RepoFile, setSystem, type System, systemOf } from "./repos-model"

type Result = { id: string; ok: boolean; output: string }
/** Queues a command and gives its id, to find its result. */
type Send = (body: any, msg: string) => Promise<string | undefined>
type Save = (after: RepoFile[], msg: string) => void

const NEW = "new"
const EXTRAS: Record<string, string> = {
  contrib: "Free software that needs non-free parts", "non-free": "Non-free software", "non-free-firmware": "Firmware and drivers of the hardware",
  restricted: "Proprietary drivers", universe: "Free software kept by the community", multiverse: "Non-free software",
}

/** The distribution's repositories as a form, the same for `sources.list` and `debian.sources`. */
function SystemForm({ files, now, busy, save }: { files: RepoFile[]; now: System; busy: boolean; save: Save }) {
  const [want, setWant] = useState(now)
  const set = (p: Partial<System>) => setWant({ ...want, ...p })
  const after = setSystem(files, want)
  const changed = changedFiles(files, after)
  return (
    <form className="flex flex-col gap-5" onSubmit={async (e) => {
      e.preventDefault()
      if (await ask(t("Change the {distro} repositories in:", { distro: now.distro }) + `\n${changed.map((f) => f.path).join("\n")}`, { action: "Apply" })) save(after, "Repositories change requested.")
    }}>
      <div className="grid gap-3 sm:grid-cols-[1fr_auto]">
        <Input label="Mirror" value={want.mirror} onChange={(e) => set({ mirror: e.target.value })} placeholder={now.mirror || "deb.debian.org/debian"} hint="Server and path, such as ftp.fr.debian.org/debian. Security updates keep their own server." />
        <Select label="Protocol" value={want.scheme} onChange={(e) => set({ scheme: e.target.value })} options={[{ value: "https", label: "HTTPS" }, { value: "http", label: "HTTP" }]} />
      </div>
      <div className="grid gap-x-8 gap-y-5 sm:grid-cols-2">
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-2 font-medium">{t("Updates")}</legend>
          {/* Security only goes on here: turning it off takes the file editor. */}
          <Check label="Security fixes" hint={now.security ? "Always on" : "Off: this host gets no security fix"} checked={want.security} disabled={now.security} onChange={(e) => set({ security: e.target.checked })} />
          <Check label="Stable updates" hint="Fixes between two releases" checked={want.updates} onChange={(e) => set({ updates: e.target.checked })} />
          <Check label="Backports" hint="Newer versions, installed only when asked for" checked={want.backports} onChange={(e) => set({ backports: e.target.checked })} />
        </fieldset>
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-2 font-medium">{t("Software")}</legend>
          {extraComps(now.distro).map((c) => (
            <Check key={c} label={<span className="font-mono text-[13px]">{c}</span>} hint={EXTRAS[c]} checked={want.comps.includes(c)} onChange={(e) => set({ comps: e.target.checked ? [...want.comps, c] : want.comps.filter((x) => x !== c) })} />
          ))}
          <Check label="Source packages" hint="Only needed to rebuild packages" checked={want.source} onChange={(e) => set({ source: e.target.checked })} />
        </fieldset>
      </div>
      <div className="flex flex-wrap gap-3">
        <Button type="submit" variant="primary" disabled={busy || !changed.length}>{t("Apply")}</Button>
        {changed.length > 0 && <Button onClick={() => setWant(now)}>{t("Undo")}</Button>}
      </div>
    </form>
  )
}

/** A repository to add, or the address of one to change. */
function RepoModal({ files, repo, code, save, onClose }: { files: RepoFile[]; repo?: Repo; code: string; save: Save; onClose: () => void }) {
  const [f, setF] = useState<NewRepo>({ name: repo?.name ?? "", uri: repo?.uris.join(" ") ?? "", suites: repo?.suites.join(" ") ?? code, comps: repo?.comps.join(" ") ?? "main", key: "" })
  const set = (p: Partial<NewRepo>) => setF({ ...f, ...p })
  const file = newRepoFile(f)
  const taken = !repo && files.some((x) => x.path === file.path)
  const ready = f.uri.trim() && f.suites.trim() && (repo || (/\/[^/]+\.sources$/.test(file.path) && !file.path.endsWith("/.sources") && !taken))
  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    const list = (s: string) => s.trim().split(/\s+/).filter(Boolean)
    save(repo ? changeRepo(files, repo, { uris: list(f.uri), suites: list(f.suites), comps: list(f.comps) }) : [...files, file], "Repositories change requested.")
    onClose()
  }
  return (
    <Modal title={repo ? "Edit the repository" : "Add a repository"} onClose={onClose}>
      <form className="flex flex-col gap-4" onSubmit={submit}>
        {!repo && <Input label="Name" autoFocus required value={f.name} onChange={(e) => set({ name: e.target.value })} placeholder="docker" hint={taken ? t("{path} exists already: pick another name.", { path: file.path }) : t("Saved as {path}", { path: f.name.trim() ? file.path : "/etc/apt/sources.list.d/….sources" })} />}
        <Input label="Address" required value={f.uri} placeholder="https://download.docker.com/linux/debian"
          onChange={(e) => set(pasted(e.target.value) ?? { uri: e.target.value })} hint={repo ? undefined : "You can paste the whole “deb …” line of its documentation here: it fills the form."} />
        <div className="grid gap-3 sm:grid-cols-2">
          <Input label="Suites" required value={f.suites} onChange={(e) => set({ suites: e.target.value })} placeholder={code} />
          <Input label="Components" value={f.comps} onChange={(e) => set({ comps: e.target.value })} placeholder="main" />
        </div>
        {!repo && <TextArea label="Signing key" rows={5} spellCheck={false} value={f.key} onChange={(e) => set({ key: e.target.value })} placeholder="-----BEGIN PGP PUBLIC KEY BLOCK-----" hint="Paste the key's text (the .asc or .gpg file linked in its documentation), or the path of a key already on the host." />}
        <div className="flex justify-end gap-3"><Button onClick={onClose}>{t("Cancel")}</Button><Button type="submit" variant="primary" disabled={!ready}>{t(repo ? "Save" : "Add")}</Button></div>
      </form>
    </Modal>
  )
}

/** The source files themselves, for whatever the forms do not cover. */
function FileEditor({ files, busy, save }: { files: RepoFile[]; busy: boolean; save: Save }) {
  const [path, setPath] = useState(files[0]?.path ?? NEW)
  const [name, setName] = useState("")
  const file = files.find((f) => f.path === path)
  const [text, setText] = useState(file?.content ?? "")
  const dir = files.some((f) => f.path.startsWith("/etc/yum.repos.d/")) ? "/etc/yum.repos.d/" : "/etc/apt/sources.list.d/"
  const put = (target: string, content: string) => [...files.filter((f) => f.path !== target), { path: target, content }]
  return (
    <div className="flex flex-col gap-3">
      <Select label="Source file" value={path} onChange={(e) => { setPath(e.target.value); setText(files.find((f) => f.path === e.target.value)?.content ?? "") }} options={[...files.map((f) => f.path), { value: NEW, label: "New file…" }]} />
      {path === NEW && <Input label="File name" value={name} onChange={(e) => setName(e.target.value)} placeholder={dir.includes("yum") ? "example.repo" : "example.list or example.sources"} hint={t("Created in {dir}. A signing key it names must already be on the host.", { dir })} />}
      <TextArea label="Content" value={text} onChange={(e) => setText(e.target.value)} rows={10} spellCheck={false} />
      <div className="flex flex-wrap gap-3">
        <Button variant="primary" disabled={busy || !text.trim() || (path === NEW && !name.trim()) || text === file?.content} onClick={() => save(put(path === NEW ? dir + name.trim() : path, text.endsWith("\n") ? text : text + "\n"), "Sources saved.")}>{t("Save")}</Button>
        {file && <Button variant="danger" disabled={busy} onClick={async () => { if (await ask(`Delete ${file.path}?`, { action: "Delete", danger: true })) save(put(file.path, ""), "Deletion requested.") }}>{t("Delete file")}</Button>}
      </div>
    </div>
  )
}

export function ReposPanel({ files, results, send }: { files: RepoFile[]; results: Result[]; send: Send }) {
  const [sent, setSent] = useState<string>()
  const [edit, setEdit] = useState<Repo | "new">()
  const [raw, setRaw] = useState(false)
  const result = results.find((r) => r.id === sent)
  const busy = !!sent && !result
  const system = systemOf(files), others = othersOf(files)
  const apt = !files.some((f) => f.path.startsWith("/etc/yum.repos.d/"))
  // Forms start again from what the host has once it changes.
  const version = files.map((f) => f.path + f.content).join("\n")
  const save: Save = async (after, msg) => {
    const changed = changedFiles(files, after)
    if (!changed.length) return
    setSent("sending") // Until the id comes back, so that nothing is sent twice.
    setSent(await send({ action: "repos", files: changed }, msg))
  }
  const remove = async (r: Repo) => {
    if (await ask(t("Remove the {name} repository? Packages installed from it stay, without updates.", { name: r.name }), { action: "Remove", danger: true })) save(removeRepo(files, r), "Deletion requested.")
  }
  return (
    <div className="flex flex-col gap-7">
      {sent && (
        <div role="status" className="rounded-box bg-raised px-4 py-3">
          {busy ? <p className="text-fg2">{t("Waiting for the host: it changes its sources, then refreshes its package index.")}</p>
            : result!.ok ? <Status cell level="ok" label="Done: the package index is refreshed." />
            : <><Status cell level="crit" label="The change failed." /><pre className="mt-2 max-h-48 overflow-auto font-mono text-xs whitespace-pre-wrap text-fg2">{result!.output}</pre></>}
        </div>
      )}
      {system && (
        <section className="flex flex-col gap-4">
          <h3 className="text-[15px] font-medium">{system.distro} <span className="text-fg3">{system.code}</span></h3>
          <SystemForm key={version} files={files} now={system} busy={busy} save={save} />
        </section>
      )}
      <section className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-[15px] font-medium">{t(system ? "Other repositories" : "Repositories")} <span className="text-fg3">{others.length}</span></h3>
          {apt && <Button disabled={busy} onClick={() => setEdit("new")}><PlusIcon className="size-5" aria-hidden />{t("Add a repository")}</Button>}
        </div>
        {others.length > 0 && (
          <ul className="divide-y divide-line rounded-box border border-line">
            {others.map((r) => (
              <li key={r.path + r.at} className="flex items-center gap-3 px-4 py-3">
                <input type="checkbox" className="switch shrink-0" disabled={busy} aria-label={t("Use {name}", { name: r.name })} checked={r.enabled} onChange={() => save(changeRepo(files, r, { enabled: !r.enabled }), r.enabled ? "Repository switched off." : "Repository switched on.")} />
                <div className={`min-w-0 flex-1 ${r.enabled ? "" : "opacity-60"}`}>
                  <p className="font-medium">{r.name}{r.types.includes("deb-src") && !r.types.includes("deb") && <span className="ml-2 text-xs text-fg3">{t("sources")}</span>}</p>
                  <p className="truncate font-mono text-xs text-fg2" title={r.uris.join(" ")}>{r.uris.join(" ")}</p>
                  <p className="truncate text-xs text-fg3" title={r.path}>{[...r.suites, ...r.comps].join(" ") || r.path}</p>
                </div>
                {r.format !== "dnf" && <IconButton label={t("Edit {name}", { name: r.name })} icon={PencilIcon} disabled={busy} onClick={() => setEdit(r)} />}
                <IconButton label={t("Remove {name}", { name: r.name })} icon={TrashIcon} disabled={busy} onClick={() => remove(r)} />
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className="flex flex-col gap-4 border-t border-line pt-4">
        <Check label="Edit the files by hand" checked={raw} onChange={(e) => setRaw(e.target.checked)} />
        {raw && <FileEditor key={version} files={files} busy={busy} save={save} />}
      </section>
      {edit && <RepoModal files={files} repo={edit === "new" ? undefined : edit} code={system?.code ?? ""} save={save} onClose={() => setEdit(undefined)} />}
    </div>
  )
}
