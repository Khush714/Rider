// @ts-nocheck
import React, { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import {
  ActivityIndicator,
  Dimensions,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type TextStyle,
  type ViewStyle,
} from "react-native";
import { c, r, t, MIN_TOUCH, MAX_W } from "./theme-redesign";

const { width: SCREEN_WIDTH } = Dimensions.get("window");
const IS_SMALL = SCREEN_WIDTH < 375;

// ------------------------------------------------------------------ utils

export function cx(...classes: (string | boolean | null | undefined | object)[]): string {
  return classes.filter(Boolean).join(" ");
}

// ------------------------------------------------------------------ toast

type ToastTone = "success" | "error" | "info";
type ToastItem = { id: number; tone: ToastTone; title: string; message?: string };

const ToastContext = createContext<{ push: (toast: Omit<ToastItem, "id">) => void } | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const counter = useRef(0);

  const dismiss = useCallback((id: number) => {
    setToasts((cur) => cur.filter((t) => t.id !== id));
  }, []);

  const push = useCallback(
    (toast: Omit<ToastItem, "id">) => {
      counter.current += 1;
      const id = counter.current;
      setToasts((cur) => [...cur.slice(-2), { ...toast, id }]);
      const timer = setTimeout(() => dismiss(id), 4600);
      return () => clearTimeout(timer);
    },
    [dismiss],
  );

  return (
    <ToastContext.Provider value={{ push }}>
      {children}
      <ToastContainer toasts={toasts} onDismiss={dismiss} />
    </ToastContext.Provider>
  );
}

export function useToast() {
  const context = useContext(ToastContext);
  if (!context) return () => undefined;
  return context.push;
}

function ToastContainer({ toasts, onDismiss }: { toasts: ToastItem[]; onDismiss: (id: number) => void }) {
  return (
    <View style={styles.toastContainer}>
      {toasts.map((toast) => {
        const tones: Record<ToastTone, ViewStyle & TextStyle> = {
          success: { borderColor: c.success, backgroundColor: c.successSoft, color: c.success },
          error: { borderColor: c.danger, backgroundColor: c.dangerSoft, color: c.danger },
          info: { borderColor: c.line, backgroundColor: c.surface, color: c.ink },
        };
        const tone = tones[toast.tone];
        return (
          <View
            key={toast.id}
            style={[
              styles.toast,
              { borderLeftWidth: 4, borderLeftColor: tone.borderColor, backgroundColor: tone.backgroundColor },
            ]}
          >
            <View style={styles.toastBody}>
              <Text style={[styles.toastTitle, { color: tone.color }]}>{toast.title}</Text>
              {toast.message && <Text style={[styles.toastMessage, { color: tone.color }]}>{toast.message}</Text>}
            </View>
            <Pressable onPress={() => onDismiss(toast.id)} style={styles.toastDismiss}>
              <Text style={{ color: tone.color, fontWeight: "700" }}>✕</Text>
            </Pressable>
          </View>
        );
      })}
    </View>
  );
}

// ------------------------------------------------------------------ button

type ButtonVariant = "primary" | "dark" | "secondary" | "ghost" | "danger" | "accent";
type ButtonSize = "lg" | "md" | "sm";

const VARIANTS: Record<ButtonVariant, ViewStyle> = {
  primary: { backgroundColor: c.brand },
  dark: { backgroundColor: c.ink },
  secondary: { backgroundColor: c.surface, borderWidth: 1.5, borderColor: c.lineStrong },
  ghost: { backgroundColor: c.brandTint },
  danger: { backgroundColor: c.danger },
  accent: { backgroundColor: c.accent },
};

const VARIANT_TEXT: Record<ButtonVariant, TextStyle> = {
  primary: { color: c.white },
  dark: { color: c.white },
  secondary: { color: c.ink },
  ghost: { color: c.brand },
  danger: { color: c.white },
  accent: { color: c.ink },
};

const SIZES: Record<ButtonSize, ViewStyle> = {
  lg: { minHeight: 56, paddingHorizontal: 20, fontSize: 16 },
  md: { minHeight: 48, paddingHorizontal: 16, fontSize: 15 },
  sm: { minHeight: 40, paddingHorizontal: 14, fontSize: 14 },
};

export function buttonStyles(options: { variant?: ButtonVariant; size?: ButtonSize; fullWidth?: boolean; className?: string } = {}) {
  const { variant = "primary", size = "md", fullWidth = false } = options;
  return {
    container: { ...styles.btnBase, ...VARIANTS[variant], ...SIZES[size], ...(fullWidth ? styles.btnFullWidth : {}) },
    text: { ...VARIANT_TEXT[variant], ...styles.btnText, ...SIZES[size] },
  };
}

export function Button({
  variant = "primary",
  size = "md",
  fullWidth = false,
  loading = false,
  onPress,
  disabled,
  children,
  style,
  textStyle,
}: {
  variant?: ButtonVariant;
  size?: ButtonSize;
  fullWidth?: boolean;
  loading?: boolean;
  onPress?: () => void;
  disabled?: boolean;
  children: ReactNode;
  style?: ViewStyle;
  textStyle?: TextStyle;
}) {
  const btnStyles = buttonStyles({ variant, size, fullWidth });
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled || loading}
      style={[btnStyles.container, style, disabled && { opacity: 0.55 }, loading && { opacity: 0.85 }]}
      accessibilityRole="button"
    >
      {loading ? (
        <ActivityIndicator size="small" color={VARIANT_TEXT[variant].color} style={styles.spinner} />
      ) : (
        <Text style={[btnStyles.text, textStyle]}>{children}</Text>
      )}
    </Pressable>
  );
}

export function IconButton({
  icon,
  label,
  onPress,
  tone = "plain",
  disabled,
}: {
  icon: ReactNode;
  label: string;
  onPress?: () => void;
  tone?: "plain" | "brand" | "dark";
  disabled?: boolean;
}) {
  const base: ViewStyle = {
    ...styles.iconButtonBase,
    ...(tone === "brand" ? { backgroundColor: c.brand } : tone === "dark" ? { backgroundColor: c.ink } : {}),
  };
  return (
    <Pressable onPress={onPress} disabled={disabled} style={[base, disabled && { opacity: 0.5 }]} accessibilityLabel={label}>
      {icon}
    </Pressable>
  );
}

// ------------------------------------------------------------------ card

export function Card({ children, style, tone }: { children?: ReactNode; style?: ViewStyle; tone?: "go" | "warn" | "bad" | "brand" }) {
  const bg = tone === "go" ? c.goBg : tone === "warn" ? c.warnSoft : tone === "bad" ? c.badBg : tone === "brand" ? c.brandTint : c.surface;
  const border = tone === "go" ? c.go : tone === "warn" ? c.warn : tone === "bad" ? c.bad : tone === "brand" ? c.brand : c.lineStrong;
  return (
    <View style={[styles.card, { backgroundColor: bg, borderColor: border }, style]}>{children}</View>
  );
}

export function SectionHeading({ title, action }: { title: string; action?: ReactNode }) {
  return (
    <View style={styles.sectionRow}>
      <Text style={styles.sectionTitle}>{title}</Text>
      {action}
    </View>
  );
}

// ------------------------------------------------------------------ status pill

type PillTone = "neutral" | "brand" | "success" | "warn" | "danger" | "info" | "accent" | "onDark";

const PILL_STYLES: Record<PillTone, { bg: string; color: string }> = {
  neutral: { bg: c.canvasDeep, color: c.inkSoft },
  brand: { bg: c.brandTint, color: c.brand },
  success: { bg: c.successSoft, color: c.success },
  warn: { bg: c.warnSoft, color: c.warn },
  danger: { bg: c.dangerSoft, color: c.danger },
  info: { bg: c.infoSoft, color: c.info },
  accent: { bg: c.accentSoft, color: c.accent },
  onDark: { bg: "rgba(255,255,255,0.12)", color: c.white },
};

export function StatusPill({ children, tone = "neutral", dot = false, style }: { children?: ReactNode; tone?: PillTone; dot?: boolean; style?: ViewStyle }) {
  const s = PILL_STYLES[tone];
  return (
    <View style={[styles.pill, { backgroundColor: s.bg }, style]}>
      {dot && <View style={[styles.pillDot, { backgroundColor: s.color }]} />}
      <Text style={[styles.pillText, { color: s.color }]}>{children}</Text>
    </View>
  );
}

// ------------------------------------------------------------------ progress bar

export function ProgressBar({ value, tone = "brand", style }: { value: number; tone?: "brand" | "accent" | "onDark"; style?: ViewStyle }) {
  const pct = Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0)) * 100;
  const fillColor = tone === "accent" ? c.accent : tone === "onDark" ? c.white : c.brand;
  return (
    <View style={[styles.progressTrack, style]}>
      <View style={[styles.progressFill, { backgroundColor: fillColor, width: `${pct}%` }]} />
    </View>
  );
}

// ------------------------------------------------------------------ toggle

export function Toggle({
  checked,
  onChange,
  label,
  disabled,
  busy,
  size = "md",
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  disabled?: boolean;
  busy?: boolean;
  size?: "md" | "lg";
}) {
  const isLarge = size === "lg";
  const trackColor = checked ? c.brand : c.lineStrong;
  const knobColor = c.white;
  return (
    <Pressable
      onPress={onChange}
      disabled={disabled || busy}
      style={[styles.toggleRoot, isLarge ? styles.toggleLarge : styles.toggleMd, { backgroundColor: trackColor }]}
      accessibilityRole="switch"
      accessibilityState={{ checked, disabled }}
    >
      <View style={[styles.toggleKnob, { backgroundColor: knobColor, transform: [{ translateX: checked ? (isLarge ? 22 : 12) : 2 }] }]}>
        {busy ? <ActivityIndicator size="small" color={c.inkSoft} /> : null}
      </View>
      <Text style={[styles.toggleLabel, isLarge ? styles.toggleLabelLg : styles.toggleLabelMd]}>{label}</Text>
    </Pressable>
  );
}

// ------------------------------------------------------------------ avatar

export function Avatar({ name, size = "md", style }: { name?: string; size?: "sm" | "md" | "lg"; style?: ViewStyle }) {
  const initials = name
    ? name.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]?.toUpperCase() ?? "").join("")
    : "SR";
  const tones = [
    ["#0E4A3A", "#1A6350"],
    ["#17201D", "#3B4A44"],
    ["#A8620C", "#D9922B"],
    ["#2A62C9", "#4B83E6"],
    ["#7A3F2C", "#B8683F"],
  ];
  const toneIndex = [...(name ?? "")].reduce((sum, ch) => sum + ch.charCodeAt(0), 0) % tones.length;
  const sizes: Record<string, ViewStyle> = {
    sm: { width: 36, height: 36, fontSize: 14 },
    md: { width: 44, height: 44, fontSize: 16 },
    lg: { width: 64, height: 64, fontSize: 22 },
  };
  const [from, to] = tones[toneIndex];
  return (
    <View
      style={[styles.avatarBase, sizes[size], style, { backgroundColor: from, borderColor: to }]}
    >
      <Text style={[styles.avatarText, { fontSize: sizes[size].fontSize }]}>{initials || "SR"}</Text>
    </View>
  );
}

// ------------------------------------------------------------------ empty / error

export function EmptyState({ icon = "info", title, description, action }: { icon?: string; title: string; description?: string; action?: ReactNode }) {
  return (
    <View style={styles.emptyContainer}>
      <View style={styles.emptyIcon}>{icon}</View>
      <Text style={styles.emptyTitle}>{title}</Text>
      {description && <Text style={styles.emptyDesc}>{description}</Text>}
      {action}
    </View>
  );
}

export function ErrorState({ title = "We couldn't load this", description = "Check your connection and try again.", onRetry, retryLabel = "Try again" }: { title?: string; description?: string; onRetry?: () => void; retryLabel?: string }) {
  return (
    <View style={styles.emptyContainer}>
      <View style={[styles.emptyIcon, { backgroundColor: c.dangerSoft }]}>⚠</View>
      <Text style={[styles.emptyTitle, { color: c.danger }]}>{title}</Text>
      <Text style={styles.emptyDesc}>{description}</Text>
      {onRetry && <Button variant="secondary" size="sm" onPress={onRetry}>{retryLabel}</Button>}
    </View>
  );
}

// ------------------------------------------------------------------ confirm dialog

export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  cancelLabel = "Cancel",
  tone = "primary",
  loading = false,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  description?: string;
  confirmLabel: string;
  cancelLabel?: string;
  tone?: "primary" | "danger";
  loading?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  if (!open) return null;
  const variant = tone === "danger" ? "danger" : "primary";
  return (
    <View style={styles.dialogOverlay}>
      <View style={styles.dialogCard}>
        <Text style={styles.dialogTitle}>{title}</Text>
        {description && <Text style={styles.dialogDesc}>{description}</Text>}
        <View style={styles.dialogActions}>
          <Button variant="secondary" size="md" fullWidth onPress={onCancel} disabled={loading}>
            {cancelLabel}
          </Button>
          <Button variant={variant as any} size="md" fullWidth onPress={onConfirm} loading={loading} disabled={loading}>
            {confirmLabel}
          </Button>
        </View>
      </View>
    </View>
  );
}

// ------------------------------------------------------------------ sheet (bottom sheet modal)

export function Sheet({
  open,
  onClose,
  title,
  subtitle,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title?: string;
  subtitle?: string;
  children: ReactNode;
}) {
  if (!open) return null;
  return (
    <View style={styles.sheetOverlay}>
      <Pressable onPress={onClose} style={styles.sheetBackdrop} />
      <View style={styles.sheetContent}>
        <View style={styles.sheetHandle} />
        {title && (
          <View style={styles.sheetHeader}>
            <Text style={styles.sheetTitle}>{title}</Text>
            {subtitle && <Text style={styles.sheetSubtitle}>{subtitle}</Text>}
          </View>
        )}
        {children}
      </View>
    </View>
  );
}

// ------------------------------------------------------------------ spinner

export function Spinner({ color = c.brand, size = 36 }: { color?: string; size?: number }) {
  return <ActivityIndicator size="large" color={color} style={{ width: size, height: size }} />;
}

// ------------------------------------------------------------------ field

export function Field({ label, hint, error, value, onChangeText, placeholder, secureTextEntry, keyboardType, autoCapitalize, maxLength, style }: {
  label: string;
  hint?: string;
  error?: string | null;
  value?: string;
  onChangeText?: (text: string) => void;
  placeholder?: string;
  secureTextEntry?: boolean;
  keyboardType?: any;
  autoCapitalize?: any;
  maxLength?: number;
  style?: TextStyle;
}) {
  return (
    <View style={styles.fieldContainer}>
      <Text style={styles.fieldLabel}>{label}</Text>
      <TextInput
        style={[styles.fieldInput, { borderColor: error ? c.danger : c.lineStrong }, style]}
        placeholder={placeholder}
        placeholderTextColor={c.inkMuted}
        value={value}
        onChangeText={onChangeText}
        secureTextEntry={secureTextEntry}
        keyboardType={keyboardType}
        autoCapitalize={autoCapitalize}
        maxLength={maxLength}
      />
      {error && <Text style={styles.fieldError}>{error}</Text>}
      {hint && !error && <Text style={styles.fieldHint}>{hint}</Text>}
    </View>
  );
}

export function TextAreaField({ label, hint, error, value, onChangeText, placeholder, rows, maxLength, style }: {
  label: string;
  hint?: string;
  error?: string | null;
  value?: string;
  onChangeText?: (text: string) => void;
  placeholder?: string;
  rows?: number;
  maxLength?: number;
  style?: TextStyle;
}) {
  return (
    <View style={styles.fieldContainer}>
      <Text style={styles.fieldLabel}>{label}</Text>
      <TextInput
        style={[styles.fieldInput, { borderColor: error ? c.danger : c.lineStrong, minHeight: (rows ?? 3) * 44 }, style]}
        placeholder={placeholder}
        placeholderTextColor={c.inkMuted}
        value={value}
        onChangeText={onChangeText}
        multiline
        numberOfLines={rows ?? 3}
        maxLength={maxLength}
      />
      {error && <Text style={styles.fieldError}>{error}</Text>}
      {hint && !error && <Text style={styles.fieldHint}>{hint}</Text>}
    </View>
  );
}

// ------------------------------------------------------------------ stat

export function Stat({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.statContainer}>
      <Text style={styles.statLabel}>{label}</Text>
      <Text style={styles.statValue}>{value}</Text>
    </View>
  );
}

export function MiniStat({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.miniStatContainer}>
      <Text style={styles.miniStatLabel}>{label}</Text>
      <Text style={styles.miniStatValue}>{value}</Text>
    </View>
  );
}

export function BarChart({ data, height = 148 }: { data: { label: string; value: number }[]; height?: number }) {
  const max = Math.max(1, ...data.map((p) => p.value));
  const sparse = data.length > 14;
  return (
    <View style={styles.barChart}>
      <View style={[styles.barRows, { height }]}>
        {data.map((point, index) => {
          const ratio = point.value / max;
          const barHeight = point.value > 0 ? Math.max(5, Math.round(ratio * 100)) : 2;
          const isLast = index === data.length - 1;
          return (
            <View key={`${point.label}-${index}`} style={styles.barGroup}>
              <View
                style={[
                  styles.bar,
                  isLast ? styles.barHighlight : styles.barDefault,
                  { height: `${barHeight}%` },
                ]}
              />
            </View>
          );
        })}
      </View>
      <View style={styles.barLabels}>
        {data.map((point, index) => (
          <Text
            key={`${point.label}-label-${index}`}
            style={[
              styles.barLabel,
              sparse && index % 5 !== 0 && index !== data.length - 1 ? { opacity: 0 } : {},
            ]}
          >
            {point.label}
          </Text>
        ))}
      </View>
    </View>
  );
}

// ------------------------------------------------------------------ skeleton

export function Skeleton({ style }: { style?: ViewStyle }) {
  return <View style={[styles.skeleton, style]} />;
}

// ------------------------------------------------------------------ styles

const styles = StyleSheet.create({
  // Toast
  toastContainer: {
    position: "absolute",
    top: 60,
    left: 0,
    right: 0,
    paddingHorizontal: 16,
    gap: 8,
    zIndex: 100,
  },
  toast: {
    flexDirection: "row",
    alignItems: "start",
    gap: 10,
    padding: 12,
    borderRadius: 12,
    borderWidth: 1,
    maxWidth: 300,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.1,
    shadowRadius: 8,
    elevation: 8,
  },
  toastBody: { flex: 1 },
  toastTitle: { fontSize: 13, fontWeight: "700", lineHeight: 18 },
  toastMessage: { fontSize: 11, opacity: 0.9, marginTop: 2 },
  toastDismiss: { padding: 4 },

  // Button
  btnBase: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 16,
    overflow: "hidden",
  },
  btnFullWidth: { width: "100%" },
  btnText: { fontWeight: "600" as const, textAlign: "center" as const },
  spinner: { marginLeft: 6 },
  spinner: { marginLeft: 6 },

  // Icon button
  iconButtonBase: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: c.lineStrong,
  },

  // Card
  card: {
    backgroundColor: c.surface,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: c.lineStrong,
    padding: 16,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.05,
    shadowRadius: 6,
    elevation: 2,
  },

  // Section heading
  sectionRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 12, paddingHorizontal: 4 },
  sectionTitle: { fontSize: 14, fontWeight: "700", color: c.ink, letterSpacing: -0.3 },

  // Pill
  pill: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: 20,
    gap: 6,
  },
  pillDot: { width: 6, height: 6, borderRadius: 3 },
  pillText: { fontSize: 10, fontWeight: "700", textTransform: "uppercase", letterSpacing: 0.8 },

  // Progress bar
  progressTrack: { height: 2, borderRadius: 1, backgroundColor: c.canvasDeep, overflow: "hidden" },
  progressFill: { height: 2, borderRadius: 1 },

  // Toggle
  toggleRoot: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: c.lineStrong,
  },
  toggleMd: { minHeight: 28 },
  toggleLarge: { minHeight: 44 },
  toggleKnob: { width: 20, height: 20, borderRadius: 10 },
  toggleLabel: { fontSize: 13, fontWeight: "600", color: c.ink },
  toggleLabelMd: { fontSize: 13 },
  toggleLabelLg: { fontSize: 15 },

  // Avatar
  avatarBase: {
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 999,
    borderWidth: 2,
  },
  avatarText: { fontWeight: "800", color: c.white },

  // Empty / Error
  emptyContainer: {
    alignItems: "center",
    paddingVertical: 48,
    paddingHorizontal: 24,
    textAlign: "center",
  },
  emptyIcon: {
    width: 56,
    height: 56,
    borderRadius: 16,
    backgroundColor: c.brandTint,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 12,
  },
  emptyTitle: { fontSize: 16, fontWeight: "700", color: c.ink },
  emptyDesc: { fontSize: 14, color: c.inkSoft, marginTop: 4, textAlign: "center", lineHeight: 20 },

  // Dialog
  dialogOverlay: {
    flex: 1,
    backgroundColor: "rgba(23, 18, 15, 0.55)",
    justifyContent: "center",
    alignItems: "center",
    padding: 24,
    zIndex: 200,
  },
  dialogCard: {
    backgroundColor: c.surface,
    borderRadius: 20,
    padding: 20,
    width: Math.min(280, SCREEN_WIDTH - 48),
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.2,
    shadowRadius: 16,
    elevation: 16,
  },
  dialogTitle: { fontSize: 16, fontWeight: "800", color: c.ink, textAlign: "center", marginBottom: 8 },
  dialogDesc: { fontSize: 14, color: c.inkSoft, textAlign: "center", lineHeight: 20, marginBottom: 16 },
  dialogActions: { gap: 8 },

  // Sheet
  sheetOverlay: {
    flex: 1,
    backgroundColor: "rgba(23, 18, 15, 0.5)",
    justifyContent: "flex-end",
    zIndex: 200,
  },
  sheetBackdrop: { style: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0 } as ViewStyle },
  sheetContent: {
    backgroundColor: c.surface,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    paddingBottom: 24,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: -4 },
    shadowOpacity: 0.2,
    shadowRadius: 12,
    elevation: 12,
    maxHeight: "90%",
  },
  sheetHandle: { width: 48, height: 4, borderRadius: 2, backgroundColor: c.lineStrong, alignSelf: "center", marginVertical: 12 },
  sheetHeader: { paddingHorizontal: 20, marginBottom: 16 },
  sheetTitle: { fontSize: 18, fontWeight: "800", color: c.ink },
  sheetSubtitle: { fontSize: 14, color: c.inkSoft, marginTop: 4, lineHeight: 20 },

  // Field
  fieldContainer: { gap: 4 },
  fieldLabel: { fontSize: 12, fontWeight: "600", color: c.inkSoft, textTransform: "uppercase", letterSpacing: 0.1 },
  fieldInput: {
    minHeight: 48,
    borderRadius: 16,
    borderWidth: 1.5,
    backgroundColor: c.surface,
    paddingHorizontal: 16,
    fontSize: 16,
    color: c.ink,
  },
  fieldError: { fontSize: 12, color: c.danger, marginTop: 4 },
  fieldHint: { fontSize: 12, color: c.inkMuted, marginTop: 4 },

  // Stat
  statContainer: { gap: 2 },
  statLabel: { fontSize: 11, fontWeight: "700", color: c.inkSoft, textTransform: "uppercase", letterSpacing: 0.1 },
  statValue: { fontSize: 18, fontWeight: "800", color: c.ink },

  // Mini stat
  miniStatContainer: { gap: 2 },
  miniStatLabel: { fontSize: 10, fontWeight: "700", color: c.inkSoft, textTransform: "uppercase", letterSpacing: 0.1 },
  miniStatValue: { fontSize: 14, fontWeight: "800", color: c.ink },

  // Bar chart
  barChart: { gap: 2 },
  barRows: { flexDirection: "row", alignItems: "flex-end", gap: 4 },
  barGroup: { flex: 1 },
  bar: { borderRadius: 4, transformOrigin: "bottom" },
  barHighlight: { backgroundColor: c.brand },
  barDefault: { backgroundColor: "#0E4A3A4D" },
  barLabels: { flexDirection: "row", gap: 4, marginTop: 6 },
  barLabel: { fontSize: 9, color: c.inkMuted, textAlign: "center" },

  // Skeleton
  skeleton: {
    backgroundColor: c.canvasDeep,
    borderRadius: 8,
    height: 16,
  },
});
