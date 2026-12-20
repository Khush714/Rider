// Redesign color palette — ported from savour-rider-app-redesign to React Native.
// Brand: deep savour green (#0e4a3a). Light, high-contrast, outdoor-readable.
export const c = {
  // Brand
  brand: "#0E4A3A",
  brandStrong: "#0B3A2D",
  brandTint: "#E7F2EE",
  brandSoft: "#1A6350",

  // Neutral
  ink: "#17120F",
  inkSoft: "#6B7280",
  inkMuted: "#9CA3AF",
  white: "#FFFFFF",

  // Surfaces
  surface: "#FFFFFF",
  surfaceMuted: "#F9FAFB",
  canvas: "#FAFAFA",
  canvasDeep: "#F3F4F6",

  // Borders
  line: "#E5E7EB",
  lineStrong: "#D1D5DB",

  // Status colors
  danger: "#DC2626",
  dangerSoft: "#FEF2F2",
  warn: "#D97706",
  warnSoft: "#FEF3C7",
  success: "#059669",
  successSoft: "#D1FAE5",
  info: "#2563EB",
  infoSoft: "#DBEAFE",
  accent: "#D97706",
  accentSoft: "#FEF3C7",

  // Legacy aliases for backward compatibility
  paper: "#FAFAFA",
  card: "#FFFFFF",
  sub: "#6B7280",
  chili: "#0E4A3A",
  go: "#0E4A3A",
  goBg: "#D1FAE5",
  bad: "#DC2626",
  badBg: "#FEF2F2",
};

export const r = { sm: 8, md: 16, lg: 24, xl: 32 };

export const t = {
  h1: { fontSize: 30, fontWeight: "800" as const, color: c.ink, letterSpacing: -0.5 },
  h2: { fontSize: 20, fontWeight: "800" as const, color: c.ink },
  h3: { fontSize: 18, fontWeight: "700" as const, color: c.ink },
  body: { fontSize: 16, color: c.ink },
  bodySoft: { fontSize: 14, color: c.inkSoft },
  sub: { fontSize: 14, color: c.inkSoft },
  muted: { fontSize: 12, color: c.inkMuted },
  caption: { fontSize: 11, color: c.inkMuted },
  num: { fontSize: 34, fontWeight: "800" as const, color: c.ink },
};

export const MIN_TOUCH = 56;
export const MAX_W = 480; // Max content width for phone feel
