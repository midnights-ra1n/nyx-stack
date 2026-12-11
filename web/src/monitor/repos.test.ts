import { describe, expect, it } from "vitest"
import { changedFiles, changeRepo, newRepoFile, othersOf, pasted, removeRepo, type RepoFile, reposOf, setSystem, type System, systemOf } from "./repos-model"

const bookworm: RepoFile[] = [
  { path: "/etc/apt/sources.list", content: [
    "# deb cdrom:[Debian GNU/Linux 12]/ bookworm main",
    "deb http://deb.debian.org/debian bookworm main contrib",
    "# deb http://deb.debian.org/debian bookworm-backports main contrib",
    "deb [arch=amd64] http://security.debian.org/debian-security bookworm-security main contrib",
    "deb http://download.proxmox.com/debian/pve bookworm pve-no-subscription",
    "",
  ].join("\n") },
  { path: "/etc/apt/sources.list.d/docker.list", content: "deb [signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/debian bookworm stable\n" },
]
// A Debian 13 cloud image, with a third party that also publishes `main` under /debian, first in the list.
const trixie: RepoFile[] = [
  { path: "/etc/apt/sources.list.d/a-tailscale.list", content: "deb [signed-by=/usr/share/keyrings/tailscale-archive-keyring.gpg] https://pkgs.tailscale.com/stable/debian trixie main\n" },
  { path: "/etc/apt/sources.list.d/debian.sources", content: "Types: deb deb-src\nURIs: mirror+file:///etc/apt/mirrors/debian.list\nSuites: trixie trixie-updates trixie-backports\nComponents: main\nSigned-By: /usr/share/keyrings/debian-archive-keyring.gpg\n\nTypes: deb deb-src\nURIs: mirror+file:///etc/apt/mirrors/debian-security.list\nSuites: trixie-security\nComponents: main\nSigned-By: /usr/share/keyrings/debian-archive-keyring.gpg\n" },
  { path: "/etc/apt/mirrors/debian.list", content: "https://deb.debian.org/debian\n" },
  { path: "/etc/apt/mirrors/debian-security.list", content: "https://deb.debian.org/debian-security\n" },
]
const set = (files: RepoFile[], change: Partial<System>) => setSystem(files, { ...systemOf(files)!, ...change })
const lines = (files: RepoFile[], i = 0) => files[i].content.trimEnd().split("\n")

describe("the system's repositories", () => {
  it("read the same from one-line and deb822 sources", () => {
    expect(systemOf(bookworm)).toEqual({ distro: "Debian", code: "bookworm", format: "line", scheme: "http", mirror: "deb.debian.org/debian", comps: ["contrib"], updates: false, backports: false, security: true, source: false })
    expect(systemOf(trixie)).toEqual({ distro: "Debian", code: "trixie", format: "deb822", scheme: "https", mirror: "deb.debian.org/debian", comps: [], updates: true, backports: true, security: true, source: true })
  })
  it("never take a third party for Debian, even under /debian with a main component", () => {
    expect(othersOf(trixie).map((r) => r.name)).toEqual(["a-tailscale"])
    expect(othersOf(bookworm).map((r) => r.name)).toEqual(["download.proxmox.com", "docker"])
    expect(changedFiles(trixie, set(trixie, { mirror: "mirror.lan/debian" })).map((f) => f.path)).toEqual(["/etc/apt/mirrors/debian.list"])
    // The mirror lists of an agent too old to send them: still Debian, with no mirror to show.
    expect(systemOf(trixie.slice(0, 2))).toMatchObject({ code: "trixie", mirror: "" })
    expect(set(trixie.slice(0, 2), { mirror: "mirror.lan/debian" })[1].content).toContain("URIs: https://mirror.lan/debian\nSuites: trixie trixie-updates")
  })
  it("know Ubuntu's, and not a PPA", () => {
    const ubuntu = [{ path: "/etc/apt/sources.list.d/ppa.sources", content: "Types: deb\nURIs: https://ppa.launchpadcontent.net/x/y/ubuntu\nSuites: noble\nComponents: main\nSigned-By:\n -----BEGIN PGP PUBLIC KEY BLOCK-----\n .\n mQ\n" },
      { path: "/etc/apt/sources.list.d/ubuntu.sources", content: "Types: deb\nURIs: http://archive.ubuntu.com/ubuntu/\nSuites: noble noble-updates\nComponents: main universe\nSigned-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg\n" }]
    expect(systemOf(ubuntu)).toMatchObject({ distro: "Ubuntu", code: "noble", comps: ["universe"], updates: true, security: false })
    expect(othersOf(ubuntu)).toHaveLength(1)
    const on = set(ubuntu, { security: true })
    expect(systemOf(on)!.security).toBe(true)
    expect(on[1].content).toContain("URIs: http://security.ubuntu.com/ubuntu\nSuites: noble-security")
  })
  it("move to another mirror, security keeping its server", () => {
    expect(lines(set(bookworm, { mirror: "https://ftp.fr.debian.org/debian/", scheme: "https" }))).toEqual([
      "# deb cdrom:[Debian GNU/Linux 12]/ bookworm main",
      "deb https://ftp.fr.debian.org/debian bookworm main contrib",
      "# deb https://ftp.fr.debian.org/debian bookworm-backports main contrib",
      "deb [arch=amd64] https://security.debian.org/debian-security bookworm-security main contrib",
      "deb http://download.proxmox.com/debian/pve bookworm pve-no-subscription",
    ])
    const http = changedFiles(trixie, set(trixie, { scheme: "http" }))
    expect(http.map((f) => f.content)).toEqual(["http://deb.debian.org/debian\n", "http://deb.debian.org/debian-security\n"])
  })
  it("switch suites, components and sources on one-line files", () => {
    expect(lines(set(bookworm, { backports: true, updates: true, comps: ["contrib", "non-free-firmware"] })).slice(1, 5)).toEqual([
      "deb http://deb.debian.org/debian bookworm main contrib non-free-firmware",
      "deb http://deb.debian.org/debian bookworm-updates main contrib non-free-firmware",
      "deb http://deb.debian.org/debian bookworm-backports main contrib non-free-firmware",
      "deb [arch=amd64] http://security.debian.org/debian-security bookworm-security main contrib non-free-firmware",
    ])
    const source = set(bookworm, { source: true })
    expect(lines(source).filter((l) => l.startsWith("deb-src"))).toHaveLength(2)
    const off = set(source, { source: false })
    expect(systemOf(off)!.source).toBe(false)
    expect(set(off, { source: true })).toEqual(source)
  })
  it("switch suites, components and sources on deb822 files, and back", () => {
    const off = set(trixie, { backports: false, updates: false, source: false, comps: ["non-free-firmware"] })
    expect(off[1].content).toBe(trixie[1].content.replaceAll("Types: deb deb-src", "Types: deb").replace("trixie trixie-updates trixie-backports", "trixie").replaceAll("Components: main", "Components: main non-free-firmware"))
    expect(set(off, { backports: true, updates: true, source: true, comps: [] })).toEqual(trixie)
  })
  it("change nothing when nothing is asked", () => {
    for (const files of [bookworm, trixie]) expect(changedFiles(files, set(files, {}))).toEqual([])
  })
})

describe("one repository", () => {
  it("switches off and on in each format", () => {
    const dnf = [{ path: "/etc/yum.repos.d/epel.repo", content: "[epel]\nname=EPEL 9\nmetalink=https://mirrors.fedoraproject.org/x\nenabled=1\n\n[epel-source]\nname=EPEL 9 - Source\nbaseurl=https://x/y\n" }]
    for (const files of [bookworm, trixie, dnf]) {
      for (const r of reposOf(files)) {
        const flip = changeRepo(files, r, { enabled: !r.enabled })
        expect(reposOf(flip).map((x) => x.enabled)).toEqual(reposOf(files).map((x) => (x.path === r.path && x.at === r.at ? !x.enabled : x.enabled)))
      }
    }
    expect(changeRepo(dnf, reposOf(dnf)[1], { enabled: false })[0].content).toBe(dnf[0].content + "enabled=0\n")
  })
  it("is taken out, and its file with it when it was alone", () => {
    const [proxmox, docker] = othersOf(bookworm)
    expect(lines(removeRepo(bookworm, proxmox))).toEqual(lines(bookworm).slice(0, 4))
    expect(removeRepo(bookworm, docker)[1].content).toBe("")
  })
  it("comes from a vendor's line, with its key inside", () => {
    const line = 'echo "deb [arch=amd64 signed-by=/etc/apt/keyrings/x.gpg] https://apt.example.com/debian trixie main extra" | sudo tee /etc/apt/sources.list.d/x.list'
    expect(pasted(line)).toEqual({ uri: "https://apt.example.com/debian", suites: "trixie", comps: "main extra", key: "/etc/apt/keyrings/x.gpg" })
    expect(pasted("https://apt.example.com/debian")).toBeNull()
    const f = newRepoFile({ name: "My Tools", uri: "https://apt.example.com", suites: "trixie", comps: "main", key: "-----BEGIN PGP PUBLIC KEY BLOCK-----\n\nmQ$1\n-----END PGP PUBLIC KEY BLOCK-----\n" })
    expect(f).toEqual({ path: "/etc/apt/sources.list.d/my-tools.sources", content: "Types: deb\nURIs: https://apt.example.com\nSuites: trixie\nComponents: main\nSigned-By:\n -----BEGIN PGP PUBLIC KEY BLOCK-----\n .\n mQ$1\n -----END PGP PUBLIC KEY BLOCK-----\n" })
    expect(reposOf([f])).toHaveLength(1)
  })
})
