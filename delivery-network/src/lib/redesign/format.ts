const INR = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  maximumFractionDigits: 0,
});

const INR_PRECISE = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/** Format paise as Indian rupees. Whole amounts drop the paise for scannability. */
export function formatPaise(paise: number, precise = false): string {
  const rupees = paise / 100;
  if (precise || !Number.isInteger(rupees)) {
    return INR_PRECISE.format(rupees);
  }
  return INR.format(rupees);
}

export function formatKm(km: number): string {
  if (!Number.isFinite(km)) return "—";
  if (km < 1) return `${Math.round(km * 1000)} m`;
  return `${km.toFixed(1)} km`;
}

export function formatMinutes(min: number): string {
  if (!Number.isFinite(min)) return "—";
  if (min < 60) return `${Math.round(min)} min`;
  const h = Math.floor(min / 60);
  const m = Math.round(min % 60);
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}

export function formatDurationSeconds(totalSeconds: number): string {
  const seconds = Math.max(0, Math.round(totalSeconds));
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

const IST_TIMEZONE = "Asia/Kolkata";

export function formatTime(value: string | Date | null | undefined): string {
  if (!value) return "—";
  return new Date(value).toLocaleTimeString("en-IN", {
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
    timeZone: IST_TIMEZONE,
  });
}

export function formatDay(value: string | Date | null | undefined): string {
  if (!value) return "—";
  return new Date(value).toLocaleDateString("en-IN", {
    day: "numeric",
    month: "short",
    timeZone: IST_TIMEZONE,
  });
}

export function formatDayTime(value: string | Date | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  const today = istDayKey(new Date());
  const key = istDayKey(date);
  const yesterday = istDayKey(new Date(Date.now() - 86_400_000));
  if (key === today) return `Today, ${formatTime(date)}`;
  if (key === yesterday) return `Yesterday, ${formatTime(date)}`;
  return `${formatDay(date)}, ${formatTime(date)}`;
}

export function relativeTime(value: string | Date): string {
  const then = new Date(value).getTime();
  const diff = Date.now() - then;
  if (diff < 45_000) return "Just now";
  if (diff < 3_600_000) return `${Math.round(diff / 60_000)} min ago`;
  if (diff < 86_400_000) return `${Math.round(diff / 3_600_000)} hr ago`;
  if (diff < 172_800_000) return "Yesterday";
  return formatDay(value);
}

/** IST day boundary helpers — the business runs on Indian Standard Time. */
const IST_OFFSET_MS = 330 * 60_000;

export function istDayKey(date: Date): string {
  const shifted = new Date(date.getTime() + IST_OFFSET_MS);
  return shifted.toISOString().slice(0, 10);
}

export function istDayStart(date: Date): Date {
  const shifted = new Date(date.getTime() + IST_OFFSET_MS);
  const start = Date.UTC(
    shifted.getUTCFullYear(),
    shifted.getUTCMonth(),
    shifted.getUTCDate(),
  );
  return new Date(start - IST_OFFSET_MS);
}

export function istWeekStart(date: Date): Date {
  const dayStart = istDayStart(date);
  const shifted = new Date(dayStart.getTime() + IST_OFFSET_MS);
  const weekday = shifted.getUTCDay(); // 0 = Sunday
  const daysSinceMonday = (weekday + 6) % 7;
  return new Date(dayStart.getTime() - daysSinceMonday * 86_400_000);
}

export function istMonthStart(date: Date): Date {
  const shifted = new Date(date.getTime() + IST_OFFSET_MS);
  const start = Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), 1);
  return new Date(start - IST_OFFSET_MS);
}

export function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");
}

export function maskPhone(phone: string): string {
  const digits = phone.replace(/\D/g, "");
  if (digits.length < 4) return "••••";
  return `•••• ${digits.slice(-4)}`;
}

export function formatPhone(phone: string): string {
  const digits = phone.replace(/\D/g, "");
  if (digits.length === 10) return `+91 ${digits.slice(0, 5)} ${digits.slice(5)}`;
  return phone;
}
