import { haversineM } from "./geo";

const MAX_BATCH_ADDED_MINUTES = 10;

export function estimateBatchAddedMinutes(
  pickup: { lat: number; lng: number },
  firstDrop: { lat: number; lng: number },
  secondDrop: { lat: number; lng: number },
  speedKmph: number,
  circuityFactor: number,
): number {
  const firstLeg = haversineM(pickup, firstDrop);
  const secondLeg = haversineM(pickup, secondDrop);
  const betweenDrops = haversineM(firstDrop, secondDrop);
  const soloBaseline = Math.max(firstLeg, secondLeg);
  const batchedRoute = Math.min(firstLeg + betweenDrops, secondLeg + betweenDrops);
  const extraDistance = Math.max(0, batchedRoute - soloBaseline) * circuityFactor;
  return extraDistance / Math.max(1, speedKmph) * 60 / 1000;
}

export function isBatchWithinRouteLimit(addedMinutes: number): boolean {
  return Number.isFinite(addedMinutes) && addedMinutes >= 0 && addedMinutes <= MAX_BATCH_ADDED_MINUTES;
}

export type ForecastConfidence = "INSUFFICIENT_DATA" | "LOW" | "MEDIUM" | "HIGH";

export function forecastConfidence(sampleDays: number): ForecastConfidence {
  if (sampleDays < 3) return "INSUFFICIENT_DATA";
  if (sampleDays < 5) return "LOW";
  if (sampleDays < 8) return "MEDIUM";
  return "HIGH";
}

export function forecastCount(totalOrders: number, sampleDays: number) {
  const confidence = forecastConfidence(sampleDays);
  return {
    forecastOrders: confidence === "INSUFFICIENT_DATA" ? null : Math.round(totalOrders / sampleDays),
    sampleDays,
    confidence,
  };
}

export function positioningRecommendation(recentOrders: number, availableRiders: number) {
  const coverage = availableRiders * 2;
  return {
    recommendation: recentOrders > coverage ? "CONSIDER_STAGING" as const : "NO_ACTION" as const,
    demandToCoverageRatio: availableRiders ? Math.round((recentOrders / availableRiders) * 100) / 100 : null,
  };
}
