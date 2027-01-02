import { describe, expect, it } from "vitest"
import { open as unseal } from "../ui/envelope"
import { asksFor, fingerprint, sealFor, wireAction } from "./sudo"

const CURVE = { name: "ECDH", namedCurve: "P-256" }
const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("")
const unhex = (s: string) => new Uint8Array(s.match(/../g)!.map((b) => parseInt(b, 16)))
const url64 = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "")

/** The other end, as agent/gate.go does it. */
async function open(host: CryptoKey, hostPublic: Uint8Array, box: string) {
  const b = Uint8Array.from(atob(box), (c) => c.charCodeAt(0))
  const point = b.slice(0, 65)
  const theirs = await crypto.subtle.importKey("raw", point, CURVE, false, [])
  const secret = await crypto.subtle.importKey("raw", await crypto.subtle.deriveBits({ name: "ECDH", public: theirs }, host, 256), "HKDF", false, ["deriveKey"])
  const info = new Uint8Array([...new TextEncoder().encode("nyx sudo v1"), ...point, ...hostPublic])
  const key = await crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(), info }, secret, { name: "AES-GCM", length: 256 }, false, ["decrypt"])
  return JSON.parse(new TextDecoder().decode(await unseal(key, new Uint8Array(), b.slice(65))))
}

async function machine() {
  const pair = await crypto.subtle.generateKey(CURVE, false, ["deriveBits"])
  return { key: pair.privateKey, public: new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)) }
}

const rule = { action: "allow", proto: "tcp", port: "443" }
const WANT = { user: "alice", password: "pâss wörd", at: 1700000000, action: { type: "firewall", op: "add", rule } }

describe("a sealed sudo password", () => {
  it("opens for the host alone, and holds what the person saw", async () => {
    const [host, other] = [await machine(), await machine()]
    const box = await sealFor(hex(host.public), { user: "alice", password: "pâss wörd" }, wireAction({ action: "firewall", op: "add", rule }, {}), 1700000000)
    expect(await open(host.key, host.public, box)).toEqual(WANT)
    await expect(open(other.key, other.public, box)).rejects.toThrow()
  })
  it("is the one the agent's tests open", async () => {
    const files = import.meta.glob("../../../agent/testdata/sudo-box.json", { query: "?raw", import: "default", eager: true }) as Record<string, string>
    const v: { key: string; public: string; box: string } = JSON.parse(Object.values(files)[0])
    const point = unhex(v.public)
    const jwk = { kty: "EC", crv: "P-256", d: url64(unhex(v.key)), x: url64(point.slice(1, 33)), y: url64(point.slice(33)) }
    expect(await open(await crypto.subtle.importKey("jwk", jwk, CURVE, false, ["deriveBits"]), point, v.box)).toEqual(WANT)
  })
  it("names the image of a container itself, as the server finds it out", () => {
    expect(wireAction({ action: "update_oci" }, { vmid: 101, oci_image: "nginx:latest" })).toEqual({ type: "update_oci", vmid: 101, image: "nginx:latest" })
  })
  it("is asked for changes only, by hosts that take one", () => {
    const sudo = { asks: ["service", "update_system"], key: "04", offered: null }
    expect(asksFor(sudo, { action: "service", op: "restart" })).toBe(true)
    expect(asksFor(sudo, { action: "service", op: "logs" })).toBe(false)
    expect(asksFor(sudo, { action: "container", op: "stop" })).toBe(false)
    expect(asksFor(null, { action: "update_system" })).toBe(false)
  })
  it("has a fingerprint to compare with the host's", async () => {
    expect(await fingerprint("04ab")).toBe("487e ce2b 44c7 affc 7e7c bddb ad88 ff2e")
  })
})
