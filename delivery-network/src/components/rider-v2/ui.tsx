"use client";

import Link from "next/link";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type TextareaHTMLAttributes,
} from "react";
import { Icon, type IconName } from "@/components/rider-v2/icons";

export function cx(...values: (string | false | null | undefined)[]): string {
  return values.filter(Boolean).join(" ");
}

export function Spinner({ className }: { className?: string }) {
  return (
    <span
      className={cx(
        "inline-block h-4 w-4 shrink-0 animate-spin rounded-full border-2 border-current border-t-transparent",
        className,
      )}
      aria-hidden="true"
    />
  );
}

/* ------------------------------------------------------------------ buttons */

type ButtonVariant = "primary" | "dark" | "secondary" | "ghost" | "danger" | "accent";
type ButtonSize = "lg" | "md" | "sm";

const VARIANTS: Record<ButtonVariant, string> = {
  primary:
    "bg-brand text-white shadow-[0_14px_28px_-16px_rgba(14,74,58,0.95)] hover:bg-brand-strong",
  dark: "bg-ink text-white shadow-[0_14px_28px_-18px_rgba(23,32,29,0.9)]",
  secondary: "border border-line-strong bg-surface text-ink hover:bg-surface-muted",
  ghost: "bg-brand-tint text-brand hover:bg-brand-soft",
  danger: "bg-danger text-white",
  accent: "bg-accent text-ink",
};

const SIZES: Record<ButtonSize, string> = {
  lg: "min-h-[3.5rem] px-6 text-[1.02rem]",
  md: "min-h-12 px-5 text-[0.95rem]",
  sm: "min-h-10 px-4 text-[0.85rem] rounded-xl",
};

export function buttonStyles(options: {
  variant?: ButtonVariant;
  size?: ButtonSize;
  fullWidth?: boolean;
  className?: string;
} = {}): string {
  const { variant = "primary", size = "md", fullWidth = false, className } = options;
  return cx(
    "inline-flex items-center justify-center gap-2 rounded-2xl font-semibold transition-[background-color,transform,opacity] duration-150 active:scale-[0.985] disabled:cursor-not-allowed disabled:opacity-55 disabled:active:scale-100 select-none",
    VARIANTS[variant],
    SIZES[size],
    fullWidth && "w-full",
    className,
  );
}

export function Button({
  variant = "primary",
  size = "md",
  fullWidth = false,
  loading = false,
  className,
  children,
  disabled,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant;
  size?: ButtonSize;
  fullWidth?: boolean;
  loading?: boolean;
}) {
  return (
    <button
      type="button"
      {...rest}
      disabled={disabled || loading}
      className={buttonStyles({ variant, size, fullWidth, className })}
    >
      {loading ? <Spinner /> : null}
      {children}
    </button>
  );
}

export function IconButton({
  icon,
  label,
  onClick,
  href,
  tone = "plain",
  className,
  disabled,
}: {
  icon: IconName;
  label: string;
  onClick?: () => void;
  href?: string;
  tone?: "plain" | "glass" | "dark" | "brand";
  className?: string;
  disabled?: boolean;
}) {
  const tones = {
    plain: "border border-line-strong bg-surface text-ink",
    glass: "sv-glass border border-white/50 text-ink shadow-float",
    dark: "bg-ink text-white",
    brand: "bg-brand text-white",
  } as const;
  const base = cx(
    "grid h-11 w-11 place-items-center rounded-full transition active:scale-95 disabled:opacity-50",
    tones[tone],
    className,
  );
  if (href) {
    return (
      <Link href={href} aria-label={label} className={base}>
        <Icon name={icon} className="h-5 w-5" />
      </Link>
    );
  }
  return (
    <button type="button" aria-label={label} onClick={onClick} disabled={disabled} className={base}>
      <Icon name={icon} className="h-5 w-5" />
    </button>
  );
}

/* -------------------------------------------------------------------- cards */

export function Card({
  children,
  className,
  as: Tag = "section",
}: {
  children: ReactNode;
  className?: string;
  as?: "section" | "div" | "article";
}) {
  return <Tag className={cx("sv-card p-5", className)}>{children}</Tag>;
}

export function SectionHeading({
  title,
  action,
  className,
}: {
  title: string;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cx("mb-3 flex items-end justify-between gap-3 px-1", className)}>
      <h2 className="text-[0.95rem] font-bold tracking-tight text-ink">{title}</h2>
      {action}
    </div>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return <div className={cx("sv-skeleton", className)} aria-hidden="true" />;
}

type PillTone = "neutral" | "brand" | "success" | "warn" | "danger" | "info" | "accent" | "onDark";

const PILL_TONES: Record<PillTone, string> = {
  neutral: "bg-canvas-deep text-ink-soft",
  brand: "bg-brand-soft text-brand",
  success: "bg-success-soft text-success",
  warn: "bg-warn-soft text-warn",
  danger: "bg-danger-soft text-danger",
  info: "bg-info-soft text-info",
  accent: "bg-accent-soft text-warn",
  onDark: "bg-white/12 text-white",
};

export function StatusPill({
  children,
  tone = "neutral",
  dot = false,
  className,
}: {
  children: ReactNode;
  tone?: PillTone;
  dot?: boolean;
  className?: string;
}) {
  return (
    <span
      className={cx(
        "inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[10.5px] font-bold uppercase tracking-[0.07em]",
        PILL_TONES[tone],
        className,
      )}
    >
      {dot ? <span className="h-1.5 w-1.5 rounded-full bg-current" /> : null}
      {children}
    </span>
  );
}

export function ProgressBar({
  value,
  tone = "brand",
  className,
  label,
}: {
  value: number;
  tone?: "brand" | "accent" | "onDark";
  className?: string;
  label?: string;
}) {
  const pct = Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0)) * 100;
  const fill = {
    brand: "bg-brand",
    accent: "bg-accent",
    onDark: "bg-white",
  }[tone];
  return (
    <div
      className={cx("h-2 w-full overflow-hidden rounded-full", tone === "onDark" ? "bg-white/20" : "bg-canvas-deep", className)}
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(pct)}
      aria-label={label ?? "Delivery progress"}
    >
      <div
        className={cx("h-full rounded-full transition-[width] duration-700 ease-out", fill)}
        style={{ width: `${pct}%` }}
      />
    </div>
  );
}

/* ------------------------------------------------------------------- inputs */

export function Field({
  label,
  hint,
  error,
  prefix,
  className,
  ...rest
}: InputHTMLAttributes<HTMLInputElement> & {
  label: string;
  hint?: string;
  error?: string | null;
  prefix?: string;
}) {
  return (
    <label className={cx("block", className)}>
      <span className="mb-1.5 block text-[0.8rem] font-semibold text-ink-soft">{label}</span>
      <span
        className={cx(
          "flex items-center gap-2 rounded-2xl border bg-surface px-4 transition-colors focus-within:border-brand",
          error ? "border-danger" : "border-line-strong",
        )}
      >
        {prefix ? <span className="text-[0.95rem] font-medium text-ink-muted">{prefix}</span> : null}
        <input
          {...rest}
          aria-invalid={error ? true : undefined}
          className="tnum min-h-[3.25rem] w-full bg-transparent text-[1rem] font-medium text-ink outline-none placeholder:font-normal placeholder:text-ink-muted"
        />
      </span>
      {error ? (
        <span className="mt-1.5 flex items-start gap-1.5 text-[0.8rem] font-medium text-danger">
          <Icon name="alert" className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          {error}
        </span>
      ) : hint ? (
        <span className="mt-1.5 block text-[0.78rem] text-ink-muted">{hint}</span>
      ) : null}
    </label>
  );
}

export function TextAreaField({
  label,
  hint,
  className,
  ...rest
}: TextareaHTMLAttributes<HTMLTextAreaElement> & { label: string; hint?: string }) {
  return (
    <label className={cx("block", className)}>
      <span className="mb-1.5 block text-[0.8rem] font-semibold text-ink-soft">{label}</span>
      <textarea
        {...rest}
        className="w-full rounded-2xl border border-line-strong bg-surface px-4 py-3 text-[1rem] text-ink outline-none transition-colors placeholder:text-ink-muted focus:border-brand"
      />
      {hint ? <span className="mt-1.5 block text-[0.78rem] text-ink-muted">{hint}</span> : null}
    </label>
  );
}

export function Toggle({
  checked,
  onChange,
  label,
  disabled,
  busy,
  size = "md",
  tone = "light",
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  disabled?: boolean;
  busy?: boolean;
  size?: "md" | "lg";
  tone?: "light" | "dark";
}) {
  const isLarge = size === "lg";
  const track = checked
    ? tone === "dark"
      ? "bg-white"
      : "bg-brand"
    : tone === "dark"
      ? "bg-white/25"
      : "bg-line-strong";
  const knob = checked
    ? tone === "dark"
      ? "bg-brand"
      : "bg-white"
    : "bg-white";
  const knobPosition = isLarge
    ? checked
      ? "translate-x-[2.3rem]"
      : "translate-x-[0.25rem]"
    : checked
      ? "translate-x-[1.4rem]"
      : "translate-x-[0.15rem]";

  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled || busy}
      onClick={() => onChange(!checked)}
      className={cx(
        "relative inline-flex shrink-0 items-center rounded-full transition-colors duration-300 disabled:cursor-not-allowed disabled:opacity-60",
        isLarge ? "h-11 w-[4.4rem]" : "h-7 w-[2.8rem]",
        track,
      )}
    >
      <span
        className={cx(
          "absolute grid place-items-center rounded-full shadow-[0_2px_6px_rgba(23,32,29,0.25)] transition-transform duration-300 ease-out",
          isLarge ? "h-9 w-9" : "h-6 w-6",
          knob,
          knobPosition,
        )}
      >
        {busy ? <Spinner className="h-3.5 w-3.5 text-ink-soft" /> : null}
      </span>
    </button>
  );
}

export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  size = "md",
  className,
}: {
  options: { value: T; label: string }[];
  value: T;
  onChange: (next: T) => void;
  size?: "md" | "sm";
  className?: string;
}) {
  return (
    <div
      className={cx(
        "inline-flex rounded-2xl border border-line/80 bg-canvas-deep/70 p-1",
        className,
      )}
      role="tablist"
    >
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(option.value)}
            className={cx(
              "rounded-xl font-semibold transition-all duration-200",
              size === "sm" ? "min-h-9 px-3 text-[0.8rem]" : "min-h-11 px-4 text-[0.85rem]",
              active ? "bg-surface text-ink shadow-[0_4px_14px_-8px_rgba(23,32,29,0.5)]" : "text-ink-soft",
            )}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

/* ------------------------------------------------------------ empty / error */

export function EmptyState({
  icon = "info",
  title,
  description,
  action,
}: {
  icon?: IconName;
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center gap-3 px-6 py-12 text-center">
      <span className="grid h-14 w-14 place-items-center rounded-2xl bg-brand-tint text-brand">
        <Icon name={icon} className="h-6 w-6" />
      </span>
      <h3 className="text-[1rem] font-bold text-ink">{title}</h3>
      {description ? <p className="max-w-[19rem] text-[0.87rem] leading-relaxed text-ink-soft">{description}</p> : null}
      {action}
    </div>
  );
}

export function ErrorState({
  title = "We couldn't load this",
  description = "Check your connection and try again.",
  onRetry,
  retryLabel = "Try again",
}: {
  title?: string;
  description?: string;
  onRetry?: () => void;
  retryLabel?: string;
}) {
  return (
    <div className="flex flex-col items-center gap-3 px-6 py-12 text-center" role="alert">
      <span className="grid h-14 w-14 place-items-center rounded-2xl bg-danger-soft text-danger">
        <Icon name="alert" className="h-6 w-6" />
      </span>
      <h3 className="text-[1rem] font-bold text-ink">{title}</h3>
      <p className="max-w-[19rem] text-[0.87rem] leading-relaxed text-ink-soft">{description}</p>
      {onRetry ? (
        <Button variant="secondary" size="sm" onClick={onRetry} className="mt-1">
          <Icon name="refresh" className="h-4 w-4" />
          {retryLabel}
        </Button>
      ) : null}
    </div>
  );
}

/* ------------------------------------------------------------------- avatar */

const AVATAR_TONES = [
  "from-[#0e4a3a] to-[#1a6b54]",
  "from-[#17201d] to-[#3b4a44]",
  "from-[#a8620c] to-[#d9922b]",
  "from-[#2a62c9] to-[#4b83e6]",
  "from-[#7a3f2c] to-[#b8683f]",
];

export function Avatar({
  name,
  size = "md",
  className,
}: {
  name: string;
  size?: "sm" | "md" | "lg";
  className?: string;
}) {
  const initials = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");
  const toneIndex =
    [...name].reduce((sum, char) => sum + char.charCodeAt(0), 0) % AVATAR_TONES.length;
  const sizes = { sm: "h-9 w-9 text-[0.72rem]", md: "h-11 w-11 text-[0.82rem]", lg: "h-16 w-16 text-[1.1rem]" };
  return (
    <span
      className={cx(
        "grid shrink-0 place-items-center rounded-full bg-gradient-to-br font-bold text-white shadow-[0_8px_18px_-12px_rgba(23,32,29,0.9)]",
        AVATAR_TONES[toneIndex],
        sizes[size],
        className,
      )}
      aria-hidden="true"
    >
      {initials || "SR"}
    </span>
  );
}

/* -------------------------------------------------------------- page header */

export function PageHeader({
  title,
  subtitle,
  backHref,
  right,
  eyebrow,
}: {
  title: string;
  subtitle?: string;
  backHref?: string;
  right?: ReactNode;
  eyebrow?: string;
}) {
  return (
    <header className="sv-glass sticky top-0 z-30 border-b border-line/60 px-5 pb-4 pt-[max(0.85rem,env(safe-area-inset-top))]">
      <div className="flex items-center gap-3">
        {backHref ? (
          <Link
            href={backHref}
            aria-label="Go back"
            className="grid h-10 w-10 shrink-0 place-items-center rounded-full border border-line-strong bg-surface text-ink transition active:scale-95"
          >
            <Icon name="chevronLeft" className="h-5 w-5" />
          </Link>
        ) : null}
        <div className="min-w-0 flex-1">
          {eyebrow ? (
            <p className="text-[0.66rem] font-bold uppercase tracking-[0.16em] text-ink-muted">{eyebrow}</p>
          ) : null}
          <h1 className="truncate text-[1.35rem] font-extrabold leading-tight tracking-tight text-ink">{title}</h1>
          {subtitle ? <p className="mt-0.5 truncate text-[0.82rem] text-ink-soft">{subtitle}</p> : null}
        </div>
        {right}
      </div>
    </header>
  );
}

/* ----------------------------------------------------------------- overlays */

function useLockBody(open: boolean) {
  useEffect(() => {
    if (!open) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previous;
    };
  }, [open]);
}

export function Sheet({
  open,
  onClose,
  title,
  subtitle,
  children,
  dismissible = true,
  maxWidthClass = "max-w-[480px]",
}: {
  open: boolean;
  onClose: () => void;
  title?: string;
  subtitle?: string;
  children: ReactNode;
  dismissible?: boolean;
  maxWidthClass?: string;
}) {
  useLockBody(open);
  useEffect(() => {
    if (!open || !dismissible) return;
    const handler = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [open, dismissible, onClose]);

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-[70] flex justify-center" role="dialog" aria-modal="true" aria-label={title ?? "Sheet"}>
      <button
        type="button"
        aria-label="Close"
        tabIndex={dismissible ? 0 : -1}
        onClick={dismissible ? onClose : undefined}
        className="absolute inset-0 cursor-default bg-ink/50 backdrop-blur-[2px] animate-fade-in"
      />
      <div
        className={cx(
          "relative mt-auto w-full animate-sheet-up overflow-y-auto rounded-t-[1.9rem] border-t border-white/50 bg-surface px-5 pb-[calc(1.4rem+env(safe-area-inset-bottom))] pt-3 shadow-float",
          "max-h-[90dvh]",
          maxWidthClass,
        )}
      >
        <div className="mx-auto mb-4 h-1.5 w-12 rounded-full bg-line-strong" />
        {title ? (
          <div className="mb-4 pr-8">
            <h2 className="text-[1.15rem] font-extrabold tracking-tight text-ink">{title}</h2>
            {subtitle ? <p className="mt-1 text-[0.85rem] leading-relaxed text-ink-soft">{subtitle}</p> : null}
          </div>
        ) : null}
        {children}
      </div>
    </div>
  );
}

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
  useLockBody(open);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-[95] grid place-items-center px-6" role="alertdialog" aria-modal="true" aria-label={title}>
      <button type="button" aria-label="Close" onClick={loading ? undefined : onCancel} className="absolute inset-0 cursor-default bg-ink/55 backdrop-blur-[2px] animate-fade-in" />
      <div className="relative w-full max-w-[22rem] animate-pop rounded-[1.6rem] border border-line bg-surface p-5 shadow-float">
        <h2 className="text-[1.05rem] font-extrabold tracking-tight text-ink">{title}</h2>
        {description ? <p className="mt-2 text-[0.88rem] leading-relaxed text-ink-soft">{description}</p> : null}
        <div className="mt-5 flex gap-2.5">
          <Button variant="secondary" fullWidth onClick={onCancel} disabled={loading}>
            {cancelLabel}
          </Button>
          <Button variant={tone === "danger" ? "danger" : "primary"} fullWidth onClick={onConfirm} loading={loading}>
            {confirmLabel}
          </Button>
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------- toasts */

export type ToastTone = "success" | "error" | "info";
type ToastItem = { id: number; tone: ToastTone; title: string; message?: string };

const ToastContext = createContext<{ push: (toast: Omit<ToastItem, "id">) => void } | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const counter = useRef(0);

  const dismiss = useCallback((id: number) => {
    setToasts((current) => current.filter((toast) => toast.id !== id));
  }, []);

  const push = useCallback(
    (toast: Omit<ToastItem, "id">) => {
      counter.current += 1;
      const id = counter.current;
      setToasts((current) => [...current.slice(-2), { ...toast, id }]);
      window.setTimeout(() => dismiss(id), 4600);
    },
    [dismiss],
  );

  return (
    <ToastContext.Provider value={{ push }}>
      {children}
      <div className="pointer-events-none fixed inset-x-0 top-[max(0.9rem,env(safe-area-inset-top))] z-[130] flex justify-center px-4" aria-live="polite" role="status">
        <div className="flex w-full max-w-[26rem] flex-col gap-2">
          {toasts.map((toast) => {
            const tones = {
              success: "border-success/25 bg-success-soft text-success",
              error: "border-danger/25 bg-danger-soft text-danger",
              info: "border-line-strong bg-surface text-ink",
            } as const;
            const icons: Record<ToastTone, IconName> = {
              success: "check",
              error: "alert",
              info: "info",
            };
            return (
              <div
                key={toast.id}
                className={cx(
                  "pointer-events-auto flex animate-fade-up items-start gap-3 rounded-2xl border px-4 py-3 shadow-float",
                  tones[toast.tone],
                )}
              >
                <Icon name={icons[toast.tone]} className="mt-0.5 h-4 w-4 shrink-0" strokeWidth={2} />
                <div className="min-w-0 flex-1">
                  <p className="text-[0.86rem] font-bold leading-snug">{toast.title}</p>
                  {toast.message ? (
                    <p className="mt-0.5 text-[0.8rem] leading-snug opacity-90">{toast.message}</p>
                  ) : null}
                </div>
                <button
                  type="button"
                  aria-label="Dismiss notification"
                  onClick={() => dismiss(toast.id)}
                  className="mt-0.5 shrink-0 opacity-70 transition hover:opacity-100"
                >
                  <Icon name="x" className="h-4 w-4" />
                </button>
              </div>
            );
          })}
        </div>
      </div>
    </ToastContext.Provider>
  );
}

export function useToast() {
  const context = useContext(ToastContext);
  if (!context) {
    return () => undefined;
  }
  return context.push;
}
