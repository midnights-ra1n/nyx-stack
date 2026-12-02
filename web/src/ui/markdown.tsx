import type { ReactNode } from "react"

/** The Markdown runbooks are written in: headings, lists, checklists, quotes, code, rules. */
export type Block =
  | { kind: "h"; level: number; text: string }
  | { kind: "p" | "quote"; text: string }
  | { kind: "code"; text: string; lang: string }
  | { kind: "list"; ordered: boolean; items: { text: string; done?: boolean }[] }
  | { kind: "hr" }

export function parseBlocks(src: string): Block[] {
  const lines = src.replace(/\r\n?/g, "\n").split("\n")
  const out: Block[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    const fence = /^```\s*(\S*)/.exec(line)
    if (fence) {
      const body: string[] = []
      for (i++; i < lines.length && !lines[i].startsWith("```"); i++) body.push(lines[i])
      out.push({ kind: "code", text: body.join("\n"), lang: fence[1] })
      i++
      continue
    }
    const h = /^(#{1,4})\s+(.*)$/.exec(line)
    if (h) { out.push({ kind: "h", level: h[1].length, text: h[2].trim() }); i++; continue }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { out.push({ kind: "hr" }); i++; continue }
    const item = /^\s*([-*+]|\d+[.)])\s+(.*)$/
    if (item.test(line)) {
      const ordered = /^\s*\d/.test(line)
      const items: { text: string; done?: boolean }[] = []
      for (; i < lines.length && item.test(lines[i]); i++) {
        const text = item.exec(lines[i])![2]
        const box = /^\[([ xX])\]\s*(.*)$/.exec(text)
        items.push(box ? { text: box[2], done: box[1] !== " " } : { text })
      }
      out.push({ kind: "list", ordered, items })
      continue
    }
    if (line.startsWith(">")) {
      const body: string[] = []
      for (; i < lines.length && lines[i].startsWith(">"); i++) body.push(lines[i].replace(/^>\s?/, ""))
      out.push({ kind: "quote", text: body.join(" ") })
      continue
    }
    if (!line.trim()) { i++; continue }
    const body: string[] = []
    for (; i < lines.length && lines[i].trim() && !/^(#{1,4}\s|```|>|\s*([-*+]|\d+[.)])\s)/.test(lines[i]); i++) body.push(lines[i].trim())
    out.push({ kind: "p", text: body.join(" ") })
  }
  return out
}

/** Only web and in-app links: a `javascript:` link would run in the page. */
export const safeHref = (url: string) => (/^(https?:\/\/|\/(?!\/)|#|mailto:)/i.test(url) ? url : "")

/** Inline code, bold, italics and links, as React nodes: nothing is ever injected as HTML. */
export function inline(text: string): ReactNode[] {
  const out: ReactNode[] = []
  const re = /`([^`]+)`|\*\*([^*]+)\*\*|\*([^*]+)\*|\[([^\]]+)\]\(([^)\s]+)\)/g
  let last = 0, m: RegExpExecArray | null, k = 0
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index))
    if (m[1]) out.push(<code key={k++} className="rounded bg-raised px-1 font-mono text-[13px]">{m[1]}</code>)
    else if (m[2]) out.push(<strong key={k++}>{m[2]}</strong>)
    else if (m[3]) out.push(<em key={k++}>{m[3]}</em>)
    else { const href = safeHref(m[5]); out.push(href ? <a key={k++} href={href} className="text-accent underline" target={href.startsWith("http") ? "_blank" : undefined} rel="noreferrer">{m[4]}</a> : m[4]) }
    last = re.lastIndex
  }
  if (last < text.length) out.push(text.slice(last))
  return out
}

export function Markdown({ source }: { source: string }) {
  return (
    <div className="flex flex-col gap-3 leading-relaxed">
      {parseBlocks(source).map((b, i) => {
        if (b.kind === "h") { const size = ["text-xl", "text-lg", "text-base", "text-[15px]"][b.level - 1]; return <div key={i} role="heading" aria-level={b.level + 1} className={`${size} mt-2 font-medium`}>{inline(b.text)}</div> }
        if (b.kind === "code") return <pre key={i} className="overflow-x-auto rounded-box border border-line bg-bg p-3 font-mono text-[13px]"><code>{b.text}</code></pre>
        if (b.kind === "quote") return <blockquote key={i} className="border-l-2 border-accent pl-3 text-fg2">{inline(b.text)}</blockquote>
        if (b.kind === "hr") return <hr key={i} className="border-line" />
        if (b.kind === "list") {
          const L = b.ordered ? "ol" : "ul"
          return <L key={i} className={`flex flex-col gap-1 pl-5 ${b.ordered ? "list-decimal" : b.items.every((x) => x.done !== undefined) ? "list-none pl-0" : "list-disc"}`}>
            {b.items.map((x, j) => <li key={j}>{x.done !== undefined ? <span className="flex items-start gap-2"><input type="checkbox" disabled checked={x.done} className="mt-1 size-4 accent-[var(--color-accent)]" aria-label={x.text} /><span className={x.done ? "text-fg3 line-through" : ""}>{inline(x.text)}</span></span> : inline(x.text)}</li>)}
          </L>
        }
        return <p key={i}>{inline(b.text)}</p>
      })}
    </div>
  )
}
