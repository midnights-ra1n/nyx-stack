import { applyPalette, GIFEncoder, quantize } from "gifenc"

/** What each inlined element keeps of its computed style, so the copy draws alone, without the page's CSS. */
const PROPS = ["fill", "fill-opacity", "stroke", "stroke-opacity", "stroke-width", "stroke-dasharray", "stroke-linecap", "stroke-linejoin", "opacity", "color",
  "font-family", "font-size", "font-weight", "paint-order", "visibility", "display", "text-anchor", "dominant-baseline"]

/** A moving stream of the map: how long one dash takes to run its length, and which way. */
interface Stream { el: SVGElement; seconds: number; back: boolean; lead?: number }

/** The dash period of the traffic streams, from `nyx-flow` in tokens.css. */
const DASH = 24
const MARGIN = 48
/** At most this many bytes in an animated GIF. */
export const GIF_MAX = 4 * 1024 * 1024

/** The page's @font-face rules for the fonts the map uses, with their files inlined: an SVG drawn as an image loads nothing. */
async function embeddedFonts(families: Set<string>) {
  const rules: string[] = []
  for (const sheet of [...document.styleSheets]) {
    let list: CSSRuleList
    try { list = sheet.cssRules } catch { continue }
    for (const r of [...list]) {
      if (!(r instanceof CSSFontFaceRule)) continue
      const family = r.style.getPropertyValue("font-family").replace(/["']/g, "").trim()
      // Latin only: the map's names, the other ranges would only add weight.
      const range = r.style.getPropertyValue("unicode-range")
      if (!families.has(family) || (range && !range.includes("U+0000"))) continue
      const url = /url\(["']?([^"')]+\.woff2)["']?\)/.exec(r.style.getPropertyValue("src"))?.[1]
      if (!url) continue
      const blob = await (await fetch(new URL(url, sheet.href ?? location.href))).blob()
      const data = await new Promise<string>((ok) => { const f = new FileReader(); f.onload = () => ok(f.result as string); f.readAsDataURL(blob) })
      rules.push(`@font-face{font-family:"${family}";font-weight:${r.style.getPropertyValue("font-weight") || "normal"};font-style:${r.style.getPropertyValue("font-style") || "normal"};src:url(${data}) format("woff2")}`)
    }
  }
  return rules.join("")
}

/**
 * A standalone copy of the map's SVG: every style inlined, the whole map in view whatever the
 * zoom, the fonts embedded, on the panel's background. Returns its traffic streams, to move
 * them frame by frame.
 */
export async function standalone(svg: SVGSVGElement, root: SVGGElement) {
  const copy = svg.cloneNode(true) as SVGSVGElement
  const from = [svg, ...svg.querySelectorAll("*")] as Element[]
  const to = [copy, ...copy.querySelectorAll("*")] as Element[]
  const families = new Set<string>()
  const streams: Stream[] = []
  from.forEach((el, i) => {
    const c = getComputedStyle(el), out = to[i] as SVGElement
    out.removeAttribute("class")
    out.setAttribute("style", PROPS.map((p) => `${p}:${c.getPropertyValue(p)}`).join(";"))
    c.fontFamily.split(",").forEach((f) => families.add(f.replace(/["']/g, "").trim()))
    if (c.animationName === "nyx-flow") {
      const seconds = parseFloat(c.animationDuration) || 1.8
      // A negative delay starts the dash that far into its run: the share of a run it is ahead.
      streams.push({ el: out, seconds, back: c.animationDirection === "reverse", lead: -(parseFloat(c.animationDelay) || 0) / seconds })
    }
  })
  // The whole map, not the part the zoom shows.
  const inner = to[from.indexOf(root)] as SVGGElement
  inner.removeAttribute("transform")
  // Room around the map for the arcs over the top row and the zones' labels.
  const [vx, vy, vw, vh] = (svg.dataset.whole ?? svg.getAttribute("viewBox")!).split(/\s+/).map(Number)
  const [x, y, w, h] = [vx - MARGIN, vy - MARGIN, vw + 2 * MARGIN, vh + 2 * MARGIN]
  copy.setAttribute("viewBox", `${x} ${y} ${w} ${h}`)
  // The panel's colour: the first ancestor that has one, as the SVG itself is transparent.
  let fill = "#1b232d"
  for (let el: Element | null = svg; el; el = el.parentElement) {
    const c = getComputedStyle(el).backgroundColor
    if (c && c !== "transparent" && !/rgba\(.*,\s*0\)$/.test(c)) { fill = c; break }
  }
  const bg = document.createElementNS("http://www.w3.org/2000/svg", "rect")
  Object.entries({ x, y, width: w, height: h, fill }).forEach(([k, v]) => bg.setAttribute(k, String(v)))
  copy.insertBefore(bg, copy.firstChild)
  const style = document.createElementNS("http://www.w3.org/2000/svg", "style")
  style.textContent = await embeddedFonts(families)
  copy.insertBefore(style, copy.firstChild)
  copy.setAttribute("xmlns", "http://www.w3.org/2000/svg")
  return { copy, streams, w, h }
}

/** The streams where they are `phase` (0 to 1) into a loop of `loop` seconds: each runs whole dashes, so the loop is seamless. */
export function placeStreams(streams: { el: { style: { strokeDashoffset: string } }; seconds: number; back: boolean; lead?: number }[], phase: number, loop: number) {
  for (const s of streams) {
    const turns = Math.max(1, Math.round(loop / s.seconds))
    const off = (DASH * (turns * phase + (s.lead ?? 0))) % DASH
    s.el.style.strokeDashoffset = String(s.back ? off : -off)
  }
}

/** The copy drawn on a canvas `scale` times its size. */
async function draw(copy: SVGSVGElement, w: number, h: number, scale: number) {
  copy.setAttribute("width", String(Math.round(w * scale)))
  copy.setAttribute("height", String(Math.round(h * scale)))
  const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(copy)], { type: "image/svg+xml" }))
  try {
    const img = new Image()
    img.src = url
    await img.decode()
    const canvas = document.createElement("canvas")
    canvas.width = Math.round(w * scale); canvas.height = Math.round(h * scale)
    canvas.getContext("2d")!.drawImage(img, 0, 0, canvas.width, canvas.height)
    return canvas
  } finally { URL.revokeObjectURL(url) }
}

const save = (blob: Blob, name: string) => {
  const a = document.createElement("a")
  a.href = URL.createObjectURL(blob)
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}

/** An SVG that opens alone anywhere: the map as drawn, Ubuntu embedded, the traffic still moving in a browser. */
export async function exportSvg(svg: SVGSVGElement, root: SVGGElement) {
  const { copy, streams, w, h } = await standalone(svg, root)
  copy.setAttribute("width", String(Math.round(w)))
  copy.setAttribute("height", String(Math.round(h)))
  for (const s of streams) {
    s.el.style.animation = `nyx-flow ${s.seconds}s linear ${(-(s.lead ?? 0) * s.seconds).toFixed(2)}s infinite${s.back ? " reverse" : ""}`
  }
  copy.querySelector("style")!.textContent += `@keyframes nyx-flow{to{stroke-dashoffset:-${DASH}}}`
  save(new Blob([new XMLSerializer().serializeToString(copy)], { type: "image/svg+xml" }), "nyx-map.svg")
}

/** PNG or JPEG at twice the map's size, sharp on a high-density screen and in print. */
export async function exportImage(svg: SVGSVGElement, root: SVGGElement, type: "png" | "jpeg") {
  const { copy, w, h } = await standalone(svg, root)
  // Capped near 8000 px wide: past that, browsers refuse a canvas.
  const canvas = await draw(copy, w, h, Math.min(2, 8000 / w, 8000 / h))
  const blob = await new Promise<Blob | null>((ok) => canvas.toBlob(ok, `image/${type}`, 0.92))
  if (!blob) throw new Error("the browser could not make the image")
  save(blob, `nyx-map.${type === "jpeg" ? "jpg" : "png"}`)
}

/**
 * An animated GIF of the traffic: 2 seconds looping at 15 frames a second. Made as large as
 * fits in 4 MB: tried at full size, then smaller until it fits.
 */
export async function exportGif(svg: SVGSVGElement, root: SVGGElement) {
  const { copy, streams, w, h } = await standalone(svg, root)
  const LOOP = 2, FRAMES = 30
  let scale = Math.min(1.5, 2400 / w, 2400 / h)
  for (let tries = 0; tries < 4; tries++) {
    const gif = GIFEncoder()
    let palette: number[][] | undefined
    for (let f = 0; f < FRAMES; f++) {
      placeStreams(streams, f / FRAMES, LOOP)
      const canvas = await draw(copy, w, h, scale)
      const { data } = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height)
      // One palette for every frame: only the dots move, and the colours stay steady.
      palette ??= quantize(data, 256)
      gif.writeFrame(applyPalette(data, palette), canvas.width, canvas.height, { palette: f ? undefined : palette, delay: Math.round((LOOP * 1000) / FRAMES), repeat: 0 })
    }
    gif.finish()
    const bytes = gif.bytes()
    if (bytes.length <= GIF_MAX) return save(new Blob([bytes], { type: "image/gif" }), "nyx-map.gif")
    scale *= Math.sqrt(GIF_MAX / bytes.length) * 0.92
  }
  throw new Error("the map is too large for a GIF under 4 MB: export a PNG instead")
}
