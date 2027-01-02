import { z } from "zod";
import { VEHICLE_TYPES } from "./constants";
import { haversineM } from "./geo";

export const dispatchConfigSchema = z.object({
  searchRadiusM: z.number().int().min(300).max(50_000),
  expandStepM: z.number().int().min(0).max(20_000),
  maxSearchRadiusM: z.number().int().min(300).max(100_000),
  offerTimeoutSec: z.number().int().min(10).max(300),
  maxOfferAttempts: z.number().int().min(1).max(50),
  maxSearchMinutes: z.number().int().min(1).max(240),
  retryDelaySec: z.number().int().min(3).max(600),
  /** One active assignment/batch per rider; an assignment may contain up to two tasks. */
  maxActiveAssignments: z.literal(1),
  maxLocationAgeSec: z.number().int().min(15).max(900),
  maxLocationAccuracyM: z.number().int().min(10).max(2000),
  dispatchLeadMinutes: z.number().int().min(0).max(120),
  allowedVehicleTypes: z.array(z.enum(VEHICLE_TYPES)).min(1),
  weights: z.object({
    pickupDistance: z.number().min(0).max(10),
    workload: z.number().min(0).max(10),
    acceptanceRate: z.number().min(0).max(10),
    idleTime: z.number().min(0).max(10),
    prepAlignment: z.number().min(0).max(10),
  }),
  arrivalToleranceM: z.number().int().min(20).max(2000),
  pickupToleranceM: z.number().int().min(20).max(2000),
  deliveryToleranceM: z.number().int().min(20).max(2000),
  actionLocationMaxAgeSec: z.number().int().min(15).max(900),
  requireReadyForPickup: z.boolean(),
  requireProofPhoto: z.boolean(),
  deliveryOtpTtlMin: z.number().int().min(10).max(1440),
  otpMaxAttempts: z.number().int().min(1).max(10),
  customerWaitMinutes: z.number().int().min(0).max(60),
  slaMinutes: z.number().int().min(10).max(240),
  avgSpeedKmph: z.number().min(5).max(80),
  circuityFactor: z.number().min(1).max(3),
  earningsHoldHours: z.number().int().min(0).max(720),
  trackingIntervalActiveSec: z.number().int().min(3).max(120),
  trackingIntervalIdleSec: z.number().int().min(10).max(600),
  staleRiderMinutes: z.number().int().min(5).max(720),
  locationRetentionDays: z.number().int().min(1).max(90),
  minPayoutPaise: z.number().int().min(0),
});
export type DispatchConfig = z.infer<typeof dispatchConfigSchema>;

export const DEFAULT_DISPATCH_CONFIG: DispatchConfig = {
  searchRadiusM: 3000,
  expandStepM: 1000,
  maxSearchRadiusM: 6000,
  offerTimeoutSec: 45,
  maxOfferAttempts: 8,
  maxSearchMinutes: 20,
  retryDelaySec: 20,
  maxActiveAssignments: 1,
  maxLocationAgeSec: 120,
  maxLocationAccuracyM: 200,
  dispatchLeadMinutes: 12,
  allowedVehicleTypes: ["BICYCLE", "SCOOTER", "BIKE", "EV_SCOOTER"],
  weights: { pickupDistance: 5, workload: 2, acceptanceRate: 2, idleTime: 1, prepAlignment: 1.5 },
  arrivalToleranceM: 250,
  pickupToleranceM: 250,
  deliveryToleranceM: 300,
  actionLocationMaxAgeSec: 180,
  requireReadyForPickup: true,
  requireProofPhoto: false,
  deliveryOtpTtlMin: 240,
  otpMaxAttempts: 5,
  customerWaitMinutes: 10,
  slaMinutes: 60,
  avgSpeedKmph: 22,
  circuityFactor: 1.35,
  earningsHoldHours: 0,
  trackingIntervalActiveSec: 10,
  trackingIntervalIdleSec: 30,
  staleRiderMinutes: 45,
  locationRetentionDays: 7,
  minPayoutPaise: 10000,
};

export type Candidate = {
  riderId: string;
  lat: number;
  lng: number;
  locationAgeSec: number;
  accuracyM: number | null;
  vehicleType: string | null;
  serviceAreaId: string | null;
  availability: string;
  approved: boolean;
  activeAssignments: number;
  hasOpenOffer: boolean;
  previouslyDeclinedTask: boolean;
  acceptanceRate: number; // 0..1
  idleSeconds: number;
};

export type DispatchTaskContext = {
  pickup: { lat: number; lng: number };
  serviceAreaId: string;
  readyInSec: number | null;
  searchRadiusM: number;
};

export type Eligibility = { eligible: boolean; reasons: string[]; pickupDistanceM: number };

export function evaluateEligibility(c: Candidate, t: DispatchTaskContext, cfg: DispatchConfig): Eligibility {
  const pickupDistanceM = haversineM({ lat: c.lat, lng: c.lng }, t.pickup);
  const reasons: string[] = [];

  if (!c.approved) reasons.push("NOT_APPROVED");
  if (c.availability !== "AVAILABLE") reasons.push("NOT_AVAILABLE");
  if (c.serviceAreaId !== t.serviceAreaId) reasons.push("WRONG_SERVICE_AREA");
  if (!c.vehicleType || !cfg.allowedVehicleTypes.includes(c.vehicleType as typeof cfg.allowedVehicleTypes[number])) reasons.push("UNSUPPORTED_VEHICLE");
  if (c.locationAgeSec > cfg.maxLocationAgeSec) reasons.push("STALE_LOCATION");
  if (c.accuracyM === null || c.accuracyM > cfg.maxLocationAccuracyM) reasons.push("POOR_LOCATION_ACCURACY");
  if (c.activeAssignments >= cfg.maxActiveAssignments) reasons.push("ACTIVE_ASSIGNMENT");
  if (c.hasOpenOffer) reasons.push("OPEN_OFFER");
  if (c.previouslyDeclinedTask) reasons.push("PREVIOUSLY_DECLINED");
  if (pickupDistanceM > t.searchRadiusM) reasons.push("OUTSIDE_SEARCH_RADIUS");

  return { eligible: reasons.length === 0, reasons, pickupDistanceM };
}

export type Ranked = { riderId: string; score: number; pickupDistanceM: number; components: Record<string, number> };

export function scoreCandidate(c: Candidate, t: DispatchTaskContext, cfg: DispatchConfig, pickupDistanceM: number): Ranked {
  const w = cfg.weights;
  const distance = Math.max(0, 1 - pickupDistanceM / t.searchRadiusM);
  const workload = 1 - c.activeAssignments / Math.max(1, cfg.maxActiveAssignments);
  const idle = Math.min(1, c.idleSeconds / 1800);
  let prep = 0.5;
  if (t.readyInSec !== null) {
    const etaSec = (pickupDistanceM * cfg.circuityFactor) / ((cfg.avgSpeedKmph * 1000) / 3600);
    prep = 1 - Math.min(1, Math.abs(etaSec - t.readyInSec) / 900);
  }
  const components = {
    pickupDistance: distance * w.pickupDistance,
    workload: workload * w.workload,
    acceptanceRate: c.acceptanceRate * w.acceptanceRate,
    idleTime: idle * w.idleTime,
    prepAlignment: prep * w.prepAlignment,
  };
  const score = Object.values(components).reduce((a, b) => a + b, 0);
  return { riderId: c.riderId, score: Math.round(score * 10000) / 10000, pickupDistanceM: Math.round(pickupDistanceM), components };
}

/** Deterministic ranking: highest score first; ties broken by nearest then riderId. */
export function rankCandidates(cs: Candidate[], t: DispatchTaskContext, cfg: DispatchConfig): { ranked: Ranked[]; rejected: { riderId: string; reasons: string[] }[] } {
  const ranked: Ranked[] = [];
  const rejected: { riderId: string; reasons: string[] }[] = [];
  for (const c of cs) {
    const e = evaluateEligibility(c, t, cfg);
    if (!e.eligible) rejected.push({ riderId: c.riderId, reasons: e.reasons });
    else ranked.push(scoreCandidate(c, t, cfg, e.pickupDistanceM));
  }
  ranked.sort((a, b) => b.score - a.score || a.pickupDistanceM - b.pickupDistanceM || a.riderId.localeCompare(b.riderId));
  return { ranked, rejected };
}

export function searchRadiusForRound(cfg: DispatchConfig, round: number): number {
  return Math.min(cfg.maxSearchRadiusM, cfg.searchRadiusM + cfg.expandStepM * Math.max(0, round));
}
