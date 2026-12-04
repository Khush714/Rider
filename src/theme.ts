// Light, high-contrast, outdoor-readable. System font = zero font payload on low-end phones.
export const c = {
  paper: "#FBF7F2", card: "#FFFFFF", ink: "#17120F", sub: "#5E544C", line: "#E6DDD2",
  chili: "#D63A1A", chiliDark: "#A92B12", ember: "#F28A1B",
  go: "#12805C", goBg: "#DDF3E9", warn: "#B25E00", warnBg: "#FFEBCC", bad: "#B3261E", badBg: "#FBE0DD",
};
export const r = { sm: 10, md: 16, lg: 24 };
export const t = {
  h1: { fontSize: 30, fontWeight: "800" as const, color: c.ink, letterSpacing: -0.5 },
  h2: { fontSize: 20, fontWeight: "800" as const, color: c.ink },
  body: { fontSize: 16, color: c.ink },
  sub: { fontSize: 14, color: c.sub },
  num: { fontSize: 34, fontWeight: "800" as const, color: c.ink, fontVariant: ["tabular-nums" as const] },
};
export const MIN_TOUCH = 56;
