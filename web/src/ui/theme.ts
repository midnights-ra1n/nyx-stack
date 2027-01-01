/** The colour themes, for the interface and for status pages. `nyx` is tokens.css as it is. */
const PRESETS: Record<string, Record<string, string>> = {
  nyx: {},
  graphite: { bg: "#111217", sidebar: "#16181d", surface: "#181b1f", raised: "#22252b", line: "#272a31", line2: "#34373e", fg: "#d8d9da", fg2: "#b4b6bc", fg3: "#92949a", "off-soft": "#23252b", "ok-soft": "#1c2d27", "warn-soft": "#2f2a1c", "crit-soft": "#33211f", "info-soft": "#1e2835" },
  black: { bg: "#000000", sidebar: "#000000", surface: "#0b0f14", raised: "#1a222c" },
  light: {
    bg: "#f3f2f0", sidebar: "#ebe9e6", surface: "#ffffff", raised: "#f0eeeb", line: "#e4e1dc", line2: "#d3cfc8", fg: "#201e1c", fg2: "#57524b", fg3: "#6b655d",
    accent: "#b85a1c", "accent-hover": "#a04c14", "accent-soft": "#f7e6d9", "accent-ink": "#ffffff",
    ok: "#1d7657", "ok-soft": "#dff1e8", warn: "#8a6100", "warn-soft": "#f7ecd0", crit: "#b3303c", "crit-soft": "#fae1e3", info: "#2867b2", "info-soft": "#dfeafa", off: "#6b655d", "off-soft": "#ebe9e5",
    s1: "#b85a1c", s2: "#2867b2", s3: "#6a55c2", s4: "#7a6a4f", s5: "#1d7657", s6: "#8a6100", s7: "#3f5fc0", s8: "#9c4f34",
  },
}

/** Dark or light text, whichever reads on this colour. */
function inkFor(hex: string) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.45 ? "#1b1209" : "#ffffff"
}

/** Tailwind colours are CSS variables, so a theme is just a set of overrides. */
export function themeVars(preset: string, accent: string) {
  const vars = Object.fromEntries(Object.entries(PRESETS[preset] ?? {}).map(([k, v]) => [`--color-${k}`, v]))
  if (accent) Object.assign(vars, { "--color-accent": accent, "--color-accent-hover": accent, "--color-s1": accent, "--color-accent-ink": inkFor(accent), "--color-accent-soft": `color-mix(in srgb, ${accent} 20%, var(--color-surface))` })
  return { ...vars, colorScheme: preset === "light" ? "light" : "dark" } as React.CSSProperties
}
