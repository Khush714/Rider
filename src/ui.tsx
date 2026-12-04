import React from "react";
import { Pressable, Text, View, StyleSheet, ActivityIndicator, TextInput } from "react-native";
import { c, r, t, MIN_TOUCH } from "./theme";
export function Btn({ label, onPress, kind = "primary", busy, disabled }: { label: string; onPress: () => void; kind?: "primary" | "ghost" | "danger"; busy?: boolean; disabled?: boolean }) {
  const bg = kind === "primary" ? c.chili : kind === "danger" ? c.badBg : c.card;
  const fg = kind === "primary" ? "#fff" : kind === "danger" ? c.bad : c.ink;
  return (
    <Pressable accessibilityRole="button" onPress={onPress} disabled={busy || disabled}
      style={({ pressed }) => [s.btn, { backgroundColor: bg, opacity: disabled ? 0.45 : pressed ? 0.85 : 1, borderWidth: kind === "ghost" ? 1.5 : 0, borderColor: c.line }]}>
      {busy ? <ActivityIndicator color={fg} /> : <Text style={{ color: fg, fontSize: 18, fontWeight: "800" }}>{label}</Text>}
    </Pressable>
  );
}
export const Card = ({ children, tone }: { children: React.ReactNode; tone?: "go" | "warn" | "bad" }) => (
  <View style={[s.card, tone === "go" && { backgroundColor: c.goBg, borderColor: c.go }, tone === "warn" && { backgroundColor: c.warnBg, borderColor: c.warn }, tone === "bad" && { backgroundColor: c.badBg, borderColor: c.bad }]}>{children}</View>
);
export const Field = (p: React.ComponentProps<typeof TextInput>) => <TextInput placeholderTextColor={c.sub} {...p} style={[s.field, p.style]} />;
export const Banner = ({ text, tone }: { text: string; tone: "warn" | "bad" }) => (
  <View style={[s.banner, { backgroundColor: tone === "bad" ? c.badBg : c.warnBg }]}><Text style={{ color: tone === "bad" ? c.bad : c.warn, fontWeight: "700" }}>{text}</Text></View>
);
export const Stat = ({ label, value }: { label: string; value: string }) => (
  <View style={{ flex: 1 }}><Text style={t.sub}>{label}</Text><Text style={t.num}>{value}</Text></View>
);
export const s = StyleSheet.create({
  btn: { minHeight: MIN_TOUCH, borderRadius: r.md, alignItems: "center", justifyContent: "center", paddingHorizontal: 20 },
  card: { backgroundColor: c.card, borderRadius: r.lg, padding: 20, borderWidth: 1.5, borderColor: c.line, gap: 10 },
  field: { minHeight: MIN_TOUCH, borderRadius: r.md, borderWidth: 1.5, borderColor: c.line, backgroundColor: c.card, paddingHorizontal: 16, fontSize: 20, color: c.ink },
  banner: { borderRadius: r.sm, padding: 12 },
  screen: { flex: 1, backgroundColor: c.paper, padding: 20, gap: 14 },
});
