import { describe, expect, it } from "vitest";
import { DEFAULT_DISPATCH_CONFIG as cfg, evaluateEligibility, rankCandidates, searchRadiusForRound, type Candidate } from "@/lib/dispatch-core";
import { canManualAvailability, canTransition, marketplaceCanCancel, riderCanCancel } from "@/lib/state-machine";
import { computeCompensation, type CompRule } from "@/lib/compensation-core";
import { evaluateProximity } from "@/lib/proximity";
import { haversineM, pointInPolygon, pointInRegion } from "@/lib/geo";
import { estimateBatchAddedMinutes, forecastConfidence, forecastCount, isBatchWithinRouteLimit, positioningRecommendation } from "@/lib/phase4-core";
import { deliveryOtp, verifyDeliveryOtp, encrypt, decrypt, normalisePhone, parseTrackingToken, trackingToken, hashPassword, verifyPassword } from "@/lib/crypto";

process.env.DELIVERY_OTP_SECRET = "unit-test-otp-secret-0123456789";
process.env.DATA_ENCRYPTION_KEY = "unit-test-encryption-key-0123456789";
process.env.TRACKING_LINK_SECRET = "unit-test-tracking-secret-012345";

const pickup = { lat: 21.706, lng: 72.997 };
const task = { pickup, serviceAreaId: "A", readyInSec: 0, searchRadiusM: 3000 };
const cand = (o: Partial<Candidate> = {}): Candidate => ({
  riderId: "r1", lat: 21.707, lng: 72.998, locationAgeSec: 10, accuracyM: 15, vehicleType: "SCOOTER", serviceAreaId: "A", availability: "AVAILABLE", approved: true,
  activeAssignments: 0, hasOpenOffer: false, previouslyDeclinedTask: false, acceptanceRate: 0.9, idleSeconds: 300, ...o,
});

describe("dispatch eligibility", () => {
  it("accepts a nearby available approved rider", () => expect(evaluateEligibility(cand(), task, cfg).eligible).toBe(true));
  it.each([
    [{ approved: false }, "NOT_APPROVED"], [{ availability: "OFFLINE" }, "NOT_AVAILABLE"], [{ serviceAreaId: "B" }, "OUTSIDE_APPROVED_AREA"], [{ vehicleType: "TRUCK" }, "VEHICLE_NOT_ALLOWED"],
    [{ locationAgeSec: 999 }, "STALE_LOCATION"], [{ accuracyM: 900 }, "POOR_GPS_ACCURACY"], [{ activeAssignments: 1 }, "AT_CAPACITY"], [{ hasOpenOffer: true }, "HAS_OPEN_OFFER"],
    [{ previouslyDeclinedTask: true }, "ALREADY_DECLINED_TASK"], [{ lat: 21.9, lng: 73.2 }, "OUTSIDE_SEARCH_RADIUS"],
  ] as [Partial<Candidate>, string][])("rejects %j with %s", (o, reason) => {
    const e = evaluateEligibility(cand(o), task, cfg);
    expect(e.eligible).toBe(false);
    expect(e.reasons).toContain(reason);
  });
});

describe("dispatch ranking", () => {
  it("prefers the nearest rider, all else equal", () => {
    const { ranked } = rankCandidates([cand({ riderId: "far", lat: 21.72 }), cand({ riderId: "near", lat: 21.7062 })], task, cfg);
    expect(ranked.map((r) => r.riderId)).toEqual(["near", "far"]);
  });
  it("is deterministic on ties (riderId order)", () => {
    const a = rankCandidates([cand({ riderId: "b" }), cand({ riderId: "a" })], task, cfg).ranked.map((r) => r.riderId);
    const b = rankCandidates([cand({ riderId: "a" }), cand({ riderId: "b" })], task, cfg).ranked.map((r) => r.riderId);
    expect(a).toEqual(["a", "b"]);
    expect(b).toEqual(a);
  });
  it("excludes ineligible riders and reports why", () => {
    const { ranked, rejected } = rankCandidates([cand({ riderId: "ok" }), cand({ riderId: "no", availability: "OFFLINE" })], task, cfg);
    expect(ranked).toHaveLength(1);
    expect(rejected[0]).toMatchObject({ riderId: "no" });
  });
  it("expands search radius per round up to the cap", () => {
    expect(searchRadiusForRound(cfg, 0)).toBe(3000);
    expect(searchRadiusForRound(cfg, 2)).toBe(5000);
    expect(searchRadiusForRound(cfg, 50)).toBe(cfg.maxSearchRadiusM);
  });
});

describe("state machine", () => {
  it("enforces strict delivery ordering", () => {
    expect(canTransition("accept", "OFFERED")).toBe(true);
    expect(canTransition("accept", "SEARCHING")).toBe(false);
    expect(canTransition("confirm_pickup", "ASSIGNED")).toBe(false); // must arrive first
    expect(canTransition("complete", "PICKED_UP")).toBe(false); // must start delivery
    expect(canTransition("complete", "ASSIGNED")).toBe(false); // no completion before pickup
    expect(canTransition("complete", "DELIVERING")).toBe(true);
  });
  it("blocks manual transitions into active statuses", () => {
    expect(canManualAvailability("OFFLINE", "AVAILABLE")).toBe(true);
    expect(canManualAvailability("OFFLINE", "ASSIGNED")).toBe(false);
    expect(canManualAvailability("AVAILABLE", "DELIVERING")).toBe(false);
    expect(canManualAvailability("DELIVERING", "OFFLINE")).toBe(false);
  });
  it("limits cancellation windows", () => {
    expect(riderCanCancel("AT_RESTAURANT")).toBe(true);
    expect(riderCanCancel("PICKED_UP")).toBe(false);
    expect(marketplaceCanCancel("SEARCHING")).toBe(true);
    expect(marketplaceCanCancel("DELIVERING")).toBe(false);
  });
});

const rules: CompRule[] = [
  { id: "b", name: "Base", kind: "BASE", params: { amountPaise: 3000 }, priority: 1, active: true },
  { id: "k", name: "Distance", kind: "PER_KM", params: { ratePaisePerKm: 700, freeKm: 2, includePickupDistance: true }, priority: 2, active: true },
  { id: "p", name: "Peak", kind: "PEAK", params: { startHour: 19, endHour: 22, flatPaise: 1500, multiplierBps: 0 }, priority: 3, active: true },
  { id: "c", name: "Cancel", kind: "CANCELLATION", params: { amountPaise: 2000 }, priority: 4, active: true },
];
describe("compensation engine", () => {
  const noon = new Date("2026-03-02T06:30:00Z"); // 12:00 IST
  const dinner = new Date("2026-03-02T14:30:00Z"); // 20:00 IST
  it("computes base + distance beyond free km", () => {
    const r = computeCompensation(rules, { outcome: "DELIVERED", deliveryDistanceM: 3000, pickupDistanceM: 1000, at: noon });
    expect(r.totalPaise).toBe(3000 + Math.round((4 - 2) * 700));
  });
  it("adds peak incentive only inside the window (IST)", () => {
    const a = computeCompensation(rules, { outcome: "DELIVERED", deliveryDistanceM: 1000, pickupDistanceM: 0, at: dinner });
    const b = computeCompensation(rules, { outcome: "DELIVERED", deliveryDistanceM: 1000, pickupDistanceM: 0, at: noon });
    expect(a.totalPaise - b.totalPaise).toBe(1500);
  });
  it("ignores inactive and expired rules", () => {
    const r = computeCompensation([{ ...rules[0], active: false }, { ...rules[1], endsAt: new Date("2020-01-01") }], { outcome: "DELIVERED", deliveryDistanceM: 5000, pickupDistanceM: 0, at: noon });
    expect(r.totalPaise).toBe(0);
  });
  it("pays only cancellation rules for cancelled outcomes", () => {
    const r = computeCompensation(rules, { outcome: "CANCELLED_AFTER_ACCEPT", deliveryDistanceM: 9000, pickupDistanceM: 0, at: noon });
    expect(r.lines.map((l) => l.kind)).toEqual(["CANCELLATION"]);
    expect(r.totalPaise).toBe(2000);
  });
  it("is deterministic regardless of rule order", () => {
    const ctx = { outcome: "DELIVERED" as const, deliveryDistanceM: 4000, pickupDistanceM: 500, at: dinner };
    expect(computeCompensation([...rules].reverse(), ctx)).toEqual(computeCompensation(rules, ctx));
  });
});

describe("proximity / location validation", () => {
  const target = { lat: 21.706, lng: 72.997 };
  const base = { target, toleranceM: 250, maxAgeSec: 180, maxAccuracyM: 200 };
  it("passes a fresh accurate fix within tolerance", () => {
    expect(evaluateProximity({ ...base, location: { ...target, accuracy: 10, recordedAt: new Date() } })).toMatchObject({ ok: true, flagged: null });
  });
  it("rejects too far without an exception", () => {
    expect(evaluateProximity({ ...base, location: { lat: 21.72, lng: 72.997, accuracy: 10, recordedAt: new Date() } })).toMatchObject({ ok: false, error: "TOO_FAR" });
  });
  it("allows too-far only with an explicit exception and flags it", () => {
    const r = evaluateProximity({ ...base, location: { lat: 21.72, lng: 72.997, accuracy: 10, recordedAt: new Date() }, exception: { code: "ADDRESS_PIN_INCORRECT" } });
    expect(r).toMatchObject({ ok: true, flagged: { reason: "TOO_FAR" } });
  });
  it("requires a location or exception; stale fixes count as missing", () => {
    expect(evaluateProximity({ ...base, location: null })).toMatchObject({ ok: false, error: "LOCATION_REQUIRED" });
    expect(evaluateProximity({ ...base, location: { ...target, accuracy: 5, recordedAt: new Date(Date.now() - 3600_000) } })).toMatchObject({ ok: false });
    expect(evaluateProximity({ ...base, location: null, exception: { code: "GPS_UNAVAILABLE" } })).toMatchObject({ ok: true, flagged: { reason: "NO_FIX" } });
  });
  it("tolerates GPS uncertainty by widening tolerance with accuracy", () => {
    const r = evaluateProximity({ ...base, location: { lat: 21.7085, lng: 72.997, accuracy: 80, recordedAt: new Date() } }); // ~278 m away, accuracy 80
    expect(r.ok).toBe(true);
  });
});

describe("geo", () => {
  it("haversine ≈ known distance", () => expect(haversineM({ lat: 21.7051, lng: 72.9959 }, { lat: 21.7151, lng: 72.9959 })).toBeCloseTo(1112, -1));
  it("polygon and radius containment", () => {
    const sq: [number, number][] = [[21.7, 72.99], [21.7, 73.0], [21.71, 73.0], [21.71, 72.99]];
    expect(pointInPolygon({ lat: 21.705, lng: 72.995 }, sq)).toBe(true);
    expect(pointInPolygon({ lat: 21.8, lng: 72.995 }, sq)).toBe(false);
    expect(pointInRegion({ lat: 21.7051, lng: 72.9959 }, { centerLat: 21.7051, centerLng: 72.9959, radiusM: 100 })).toBe(true);
  });
});

describe("Phase 4 batching and planning", () => {
  it("calculates added route time for same-pickup drops and enforces the ten-minute cap", () => {
    const pickup = { lat: 21.706, lng: 72.997 };
    const nearDrop = { lat: 21.715, lng: 73.005 };
    const adjacentDrop = { lat: 21.716, lng: 73.006 };
    const added = estimateBatchAddedMinutes(pickup, nearDrop, adjacentDrop, cfg.avgSpeedKmph, cfg.circuityFactor);
    expect(added).toBeGreaterThanOrEqual(0);
    expect(isBatchWithinRouteLimit(added)).toBe(true);
    expect(isBatchWithinRouteLimit(10.01)).toBe(false);
    expect(isBatchWithinRouteLimit(Number.NaN)).toBe(false);
  });
  it("withholds forecasts until three observations and labels confidence", () => {
    expect(forecastCount(9, 2)).toEqual({ forecastOrders: null, sampleDays: 2, confidence: "INSUFFICIENT_DATA" });
    expect(forecastCount(12, 4)).toEqual({ forecastOrders: 3, sampleDays: 4, confidence: "LOW" });
    expect(forecastConfidence(7)).toBe("MEDIUM");
    expect(forecastConfidence(8)).toBe("HIGH");
  });
  it("provides staging suggestions only from aggregate supply and demand", () => {
    expect(positioningRecommendation(8, 2)).toMatchObject({ recommendation: "CONSIDER_STAGING", demandToCoverageRatio: 4 });
    expect(positioningRecommendation(1, 2).recommendation).toBe("NO_ACTION");
    expect(positioningRecommendation(4, 0).demandToCoverageRatio).toBeNull();
  });
});

describe("delivery OTP & crypto", () => {
  it("OTP is stable per (task,version), 6 digits, verifies server-side", () => {
    const o = deliveryOtp("t1", 1);
    expect(o).toMatch(/^\d{6}$/);
    expect(deliveryOtp("t1", 1)).toBe(o);
    expect(verifyDeliveryOtp("t1", 1, o)).toBe(true);
  });
  it("rejects wrong, malformed, other-task and stale-version OTPs", () => {
    const o = deliveryOtp("t1", 1);
    const wrong = o === "000000" ? "000001" : "000000";
    expect(verifyDeliveryOtp("t1", 1, wrong)).toBe(false);
    expect(verifyDeliveryOtp("t1", 1, "12345")).toBe(false);
    expect(verifyDeliveryOtp("t2", 1, o)).toBe(false);
    expect(verifyDeliveryOtp("t1", 2, o)).toBe(deliveryOtp("t1", 2) === o);
  });
  it("encrypts round-trip and detects tampering", () => {
    const c = encrypt("+919876543210");
    expect(c).not.toContain("9876");
    expect(decrypt(c)).toBe("+919876543210");
    const parts = c.split(".");
    parts[3] = Buffer.from("tampered").toString("base64url");
    expect(() => decrypt(parts.join("."))).toThrow();
  });
  it("normalises Indian phone numbers and rejects junk", () => {
    expect(normalisePhone("98765 43210")).toBe("+919876543210");
    expect(normalisePhone("+91-9876543210")).toBe("+919876543210");
    expect(normalisePhone("12345")).toBeNull();
    expect(normalisePhone("5876543210")).toBeNull();
  });
  it("tracking tokens reject tampering", () => {
    const id = "123e4567-e89b-12d3-a456-426614174000";
    const t = trackingToken(id);
    expect(parseTrackingToken(t)).toBe(id);
    expect(parseTrackingToken(t.slice(0, -2) + "00")).toBeNull();
    expect(parseTrackingToken("garbage")).toBeNull();
  });
  it("hashes passwords with scrypt", () => {
    const h = hashPassword("s3cret!");
    expect(verifyPassword("s3cret!", h)).toBe(true);
    expect(verifyPassword("nope", h)).toBe(false);
  });
});
