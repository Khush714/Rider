export function clampQueueBatchLimit(limit: number, maximum: number): number {
  if (!Number.isFinite(limit) || !Number.isFinite(maximum)) return 0;
  return Math.max(0, Math.min(Math.floor(maximum), Math.floor(limit)));
}

export function outboundRetryDelayMs(attempts: number): number {
  const safeAttempts = Math.max(0, Math.floor(attempts));
  return Math.min(3600, 15 * 2 ** safeAttempts) * 1000;
}

export function notificationRetryDelayMs(attempts: number): number {
  return Math.max(0, Math.floor(attempts)) * 60_000;
}

export function hasReachedAttemptLimit(attempts: number, maximum: number): boolean {
  return attempts >= maximum;
}