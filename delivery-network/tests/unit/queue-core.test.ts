import { describe, expect, it } from "vitest";
import {
  clampQueueBatchLimit,
  outboundRetryDelayMs,
  notificationRetryDelayMs,
  hasReachedAttemptLimit,
} from "@/lib/queue-core";

describe("queue core", () => {
  it("clamps batch sizes safely", () => {
    expect(clampQueueBatchLimit(20, 5)).toBe(5);
    expect(clampQueueBatchLimit(2.9, 5)).toBe(2);
    expect(clampQueueBatchLimit(-1, 5)).toBe(0);
    expect(clampQueueBatchLimit(Number.NaN, 5)).toBe(0);
  });

  it("uses exponential outbound retry delays capped at one hour", () => {
    expect(outboundRetryDelayMs(1)).toBe(30_000);
    expect(outboundRetryDelayMs(1)).toBe(30_000);
    expect(outboundRetryDelayMs(2)).toBe(60_000);
    expect(outboundRetryDelayMs(3)).toBe(120_000);
    expect(outboundRetryDelayMs(8)).toBe(3_600_000);
    expect(outboundRetryDelayMs(20)).toBe(3_600_000);
  });

  it("uses linear notification retry delays", () => {
    expect(notificationRetryDelayMs(1)).toBe(60_000);
    expect(notificationRetryDelayMs(3)).toBe(180_000);
    expect(notificationRetryDelayMs(5)).toBe(300_000);
  });

  it("detects when the attempt limit is reached", () => {
    expect(hasReachedAttemptLimit(4, 5)).toBe(false);
    expect(hasReachedAttemptLimit(5, 5)).toBe(true);
    expect(hasReachedAttemptLimit(10, 5)).toBe(true);
  });
});