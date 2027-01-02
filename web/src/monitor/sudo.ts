/**
 * Passwords for the root part of an agent. What changes a host takes the name and the password
 * of someone who may use sudo there: both are sealed here, with the action, for the key of that
 * host alone. The server carries a box it cannot open. agent/gate.go is the other end.
 */
import { type Bytes, seal } from "../ui/envelope"

export interface Credentials { user: string; password: string }
/** `key`: the one a person trusted for this host, empty before. `offered`: the one its agent gives, when it is another. */
export interface Sudo { asks: string[]; key: string; offered: string | null }

const INFO = "nyx sudo v1"
const CURVE = { name: "ECDH", namedCurve: "P-256" }
const enc = new TextEncoder()

const join = (...parts: Bytes[]): Bytes => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  parts.reduce((at, p) => (out.set(p, at), at + p.length), 0)
  return out
}
const unhex = (s: string): Bytes => new Uint8Array((s.match(/../g) ?? []).map((b) => parseInt(b, 16)))

/** The body of a command, as `POST /api/hosts/{id}/command` takes it. */
export interface Body { action: string; op?: string; [field: string]: unknown }
/** What a host's JSON tells of what matters here. */
export interface SudoHost { id: string; name: string; parent?: string; vmid?: number; oci_image?: string; sudo?: Sudo | null }

/** Whether a host takes a password for this command. Reading a service changes nothing. */
export const asksFor = (sudo: Sudo | null | undefined, body: Body) =>
  !!sudo?.asks.includes(body.action) && (body.action !== "service" || ["start", "stop", "restart"].includes(body.op ?? ""))

/** The command as the agent knows it: this is what runs, whatever the server sends along. */
export function wireAction(body: Body, host: Pick<SudoHost, "vmid" | "oci_image">) {
  const { action: type, ...rest } = body
  return type === "update_oci" ? { type, vmid: host.vmid, image: host.oci_image } : { type, ...rest }
}

export async function sealFor(hostKey: string, who: Credentials, action: object, at = Math.floor(Date.now() / 1000)): Promise<string> {
  const host = unhex(hostKey)
  const theirs = await crypto.subtle.importKey("raw", host, CURVE, false, [])
  const mine = await crypto.subtle.generateKey(CURVE, false, ["deriveBits"])
  const point = new Uint8Array(await crypto.subtle.exportKey("raw", mine.publicKey))
  const secret = await crypto.subtle.importKey("raw", await crypto.subtle.deriveBits({ name: "ECDH", public: theirs }, mine.privateKey, 256), "HKDF", false, ["deriveKey"])
  const key = await crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(), info: join(enc.encode(INFO), point, host) }, secret, { name: "AES-GCM", length: 256 }, false, ["encrypt"])
  const box = join(point, await seal(key, new Uint8Array(), enc.encode(JSON.stringify({ ...who, at, action }))))
  let text = ""
  for (const b of box) text += String.fromCharCode(b)
  return btoa(text)
}

/** What `nyx-agent sudo-key` prints on the host, to compare by eye. */
export async function fingerprint(key: string) {
  const sum = new Uint8Array(await crypto.subtle.digest("SHA-256", unhex(key)))
  return [...sum.subarray(0, 16)].map((b) => b.toString(16).padStart(2, "0")).join("").match(/.{4}/g)!.join(" ")
}
