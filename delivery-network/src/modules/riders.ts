import { and, desc, eq, ilike, or, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { adminUsers, riderAvailability, riderDocuments, riderPayouts, riderSessions, riders, serviceAreas, supportTickets, deliveryTasks, riderVehicleChangeRequests, riderTrainingProgress } from "@/db/schema";
import { DOCUMENT_KINDS, REQUIRED_DOCUMENTS, RIDER_TRAINING_VERSION, TERMS_VERSION, VEHICLE_DOCUMENTS, VEHICLE_TYPES, type DocumentKind } from "@/lib/constants";
import { E, parse } from "@/lib/http";
import { encrypt, maskPhone, normalisePhone } from "@/lib/crypto";
import { audit, notify } from "./core";
import { getPrivateFile, putPrivateFile } from "./storage";

type Rider = typeof riders.$inferSelect;

export const profileSchema = z.object({
  fullName: z.string().trim().min(2).max(80).optional(),
  address: z.string().trim().min(8).max(240).optional(),
  city: z.string().trim().min(2).max(60).optional(),
  emergencyName: z.string().trim().min(2).max(80).optional(),
  emergencyPhone: z.string().optional(),
  vehicleType: z.enum(VEHICLE_TYPES).optional(),
  vehicleRegistration: z.string().trim().toUpperCase().regex(/^[A-Z]{2}\d{1,2}[A-Z]{0,3}\d{4}$/, "Format e.g. GJ16AB1234").optional(),
});

export const bankSchema = z.object({
  holder: z.string().trim().min(2).max(80),
  accountNumber: z.string().regex(/^\d{9,18}$/, "Account number must be 9–18 digits"),
  ifsc: z.string().trim().toUpperCase().regex(/^[A-Z]{4}0[A-Z0-9]{6}$/, "Invalid IFSC"),
  upiId: z.string().trim().regex(/^[\w.\-]{2,}@[\w]{2,}$/).optional(),
});

/** Rider's own view. Contains no document storage keys, no full bank account number. */
export async function riderSelfView(r: Rider) {
  const docs = await db.select().from(riderDocuments).where(eq(riderDocuments.riderId, r.id)).orderBy(desc(riderDocuments.createdAt));
  const latest = new Map<string, (typeof docs)[number]>();
  for (const d of docs) if (d.status !== "SUPERSEDED" && !latest.has(d.kind)) latest.set(d.kind, d);
  const [area] = r.serviceAreaId ? await db.select().from(serviceAreas).where(eq(serviceAreas.id, r.serviceAreaId)).limit(1) : [];
  const needsVehicle = r.vehicleType && r.vehicleType !== "BICYCLE";
  const required = [...REQUIRED_DOCUMENTS, ...(needsVehicle ? VEHICLE_DOCUMENTS : [])];
  return {
    id: r.id,
    phone: r.phone,
    fullName: r.fullName,
    address: r.address,
    city: r.city,
    emergencyName: r.emergencyName,
    emergencyPhone: r.emergencyPhone,
    vehicleType: r.vehicleType,
    vehicleRegistration: r.vehicleRegistration,
    onboardingStatus: r.onboardingStatus,
    statusReason: r.statusReason,
    bank: r.bankAccountLast4 ? { holder: r.bankHolder, last4: r.bankAccountLast4, ifsc: r.bankIfsc, hasUpi: !!r.upiIdEnc } : null,
    termsAccepted: !!r.termsAcceptedAt,
    termsVersion: TERMS_VERSION,
    training: { completed: r.trainingVersion === RIDER_TRAINING_VERSION, version: r.trainingVersion, score: r.trainingScore },
    locationConsent: !!r.locationConsentAt,
    serviceArea: area ? { id: area.id, name: area.name, city: area.city, status: area.status } : null,
    requiredDocuments: required,
    documents: [...latest.values()].map((d) => ({ id: d.id, kind: d.kind, status: d.status, reason: d.reviewReason, uploadedAt: d.createdAt })),
  };
}

const EDITABLE = ["REGISTRATION_INCOMPLETE", "REJECTED"];

export async function updateProfile(r: Rider, input: unknown) {
  const p = parse(profileSchema, input);
  if (!EDITABLE.includes(r.onboardingStatus)) {
    // Verified riders may only maintain their emergency contact.
    if (p.fullName || p.address || p.city || p.vehicleType || p.vehicleRegistration) throw E.forbidden("Profile is locked after submission. Contact support to change verified details.", "PROFILE_LOCKED");
  }
  let emergencyPhone: string | undefined;
  if (p.emergencyPhone !== undefined) {
    const n = normalisePhone(p.emergencyPhone);
    if (!n) throw E.unprocessable("INVALID_PHONE", "Invalid emergency contact number");
    if (n === r.phone) throw E.unprocessable("INVALID_EMERGENCY_CONTACT", "Emergency contact must be a different person");
    emergencyPhone = n;
  }
  await db
    .update(riders)
    .set({ ...p, emergencyPhone: emergencyPhone ?? undefined, updatedAt: new Date() })
    .where(eq(riders.id, r.id));
  await audit(db, { actorType: "RIDER", actorId: r.id, action: "rider.profile_updated", entityType: "rider", entityId: r.id, payload: { fields: Object.keys(p) } });
}

export async function updateBank(r: Rider, input: unknown) {
  const b = parse(bankSchema, input);
  if (!EDITABLE.includes(r.onboardingStatus) && r.onboardingStatus !== "APPROVED") throw E.forbidden("Bank details cannot be changed now");
  const [{ n }] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(riderPayouts)
    .where(and(eq(riderPayouts.riderId, r.id), sql`${riderPayouts.status} in ('REQUESTED','APPROVED','PROCESSING')`));
  if (n > 0) throw E.conflict("PAYOUT_IN_PROGRESS", "Bank details cannot change while a payout is in progress");
  await db
    .update(riders)
    .set({ bankHolder: b.holder, bankAccountEnc: encrypt(b.accountNumber), bankAccountLast4: b.accountNumber.slice(-4), bankIfsc: b.ifsc, upiIdEnc: b.upiId ? encrypt(b.upiId) : null, updatedAt: new Date() })
    .where(eq(riders.id, r.id));
  await audit(db, { actorType: "RIDER", actorId: r.id, action: "rider.bank_updated", entityType: "rider", entityId: r.id, payload: { last4: b.accountNumber.slice(-4) } });
}

export async function uploadDocument(r: Rider, kind: string, buf: Buffer) {
  if (!(DOCUMENT_KINDS as readonly string[]).includes(kind)) throw E.badRequest("Unknown document kind");
  if (!EDITABLE.includes(r.onboardingStatus) && r.onboardingStatus !== "APPROVED" && r.onboardingStatus !== "PENDING_VERIFICATION") throw E.forbidden("Documents cannot be uploaded now");
  if (r.onboardingStatus === "APPROVED" && VEHICLE_DOCUMENTS.includes(kind as DocumentKind)) {
    const [existing] = await db.select({ status: riderDocuments.status })
      .from(riderDocuments)
      .where(and(eq(riderDocuments.riderId, r.id), eq(riderDocuments.kind, kind), sql`${riderDocuments.status} <> 'SUPERSEDED'`))
      .orderBy(desc(riderDocuments.createdAt)).limit(1);
    if (existing && existing.status !== "REJECTED") {
      const [request] = await db.select({ id: riderVehicleChangeRequests.id, vehicleType: riderVehicleChangeRequests.vehicleType })
        .from(riderVehicleChangeRequests).where(and(eq(riderVehicleChangeRequests.riderId, r.id), eq(riderVehicleChangeRequests.status, "PENDING"))).limit(1);
      if (!request || request.vehicleType === "BICYCLE") throw E.forbidden("Vehicle documents can only be updated for a pending motor-vehicle change request");
    }
  }
  const f = await putPrivateFile(buf, { allowPdf: kind !== "PROFILE_PHOTO" });
  const doc = await db.transaction(async (tx) => {
    await tx
      .update(riderDocuments)
      .set({ status: "SUPERSEDED" })
      .where(and(eq(riderDocuments.riderId, r.id), eq(riderDocuments.kind, kind), sql`${riderDocuments.status} <> 'SUPERSEDED'`));
    const [d] = await tx.insert(riderDocuments).values({ riderId: r.id, kind, storageKey: f.key, mime: f.mime, sizeBytes: f.size, sha256: f.sha256 }).returning();
    await audit(tx, { actorType: "RIDER", actorId: r.id, action: "rider.document_uploaded", entityType: "rider_document", entityId: d.id, payload: { kind } });
    return d;
  });
  return { id: doc.id, kind: doc.kind, status: doc.status };
}

export async function submitOnboarding(r: Rider, input: { acceptTerms: boolean; locationConsent: boolean }) {
  if (!EDITABLE.includes(r.onboardingStatus)) throw E.conflict("ALREADY_SUBMITTED", "Application already submitted");
  if (!input.acceptTerms) throw E.unprocessable("TERMS_REQUIRED", "You must accept the delivery partner agreement");
  if (!input.locationConsent) throw E.unprocessable("LOCATION_CONSENT_REQUIRED", "Location consent is required to receive deliveries");
  const missing: string[] = [];
  if (!r.fullName) missing.push("fullName");
  if (!r.address) missing.push("address");
  if (!r.city) missing.push("city");
  if (!r.emergencyName || !r.emergencyPhone) missing.push("emergencyContact");
  if (!r.vehicleType) missing.push("vehicleType");
  if (r.vehicleType && r.vehicleType !== "BICYCLE" && !r.vehicleRegistration) missing.push("vehicleRegistration");
  if (!r.bankAccountEnc) missing.push("bank");
  const docs = await db.select().from(riderDocuments).where(and(eq(riderDocuments.riderId, r.id), sql`${riderDocuments.status} in ('PENDING','VERIFIED')`));
  const have = new Set(docs.map((d) => d.kind));
  const needed: DocumentKind[] = [...REQUIRED_DOCUMENTS, ...(r.vehicleType && r.vehicleType !== "BICYCLE" ? VEHICLE_DOCUMENTS : [])];
  for (const k of needed) if (!have.has(k)) missing.push(`document:${k}`);
  if (missing.length) throw E.unprocessable("ONBOARDING_INCOMPLETE", "Complete all onboarding steps first", { missing });
  if (r.trainingVersion !== RIDER_TRAINING_VERSION) throw E.unprocessable("TRAINING_REQUIRED", "Complete rider safety training before submitting your application");
  await db
    .update(riders)
    .set({ onboardingStatus: "PENDING_VERIFICATION", statusReason: null, termsAcceptedAt: new Date(), termsVersion: TERMS_VERSION, locationConsentAt: new Date(), submittedAt: new Date(), updatedAt: new Date() })
    .where(eq(riders.id, r.id));
  await audit(db, { actorType: "RIDER", actorId: r.id, action: "rider.onboarding_submitted", entityType: "rider", entityId: r.id });
}

/* ───────────────────────── Admin side ───────────────────────── */
export async function listRiderDocuments(o: { status?: string; limit: number; offset: number }) {
  const where = o.status ? eq(riderDocuments.status, o.status) : undefined;
  const rows = await db
    .select({
      id: riderDocuments.id,
      riderId: riderDocuments.riderId,
      riderName: riders.fullName,
      kind: riderDocuments.kind,
      status: riderDocuments.status,
      createdAt: riderDocuments.createdAt,
      reviewReason: riderDocuments.reviewReason,
    })
    .from(riderDocuments)
    .innerJoin(riders, eq(riderDocuments.riderId, riders.id))
    .where(where)
    .orderBy(desc(riderDocuments.createdAt))
    .limit(o.limit)
    .offset(o.offset);
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(riderDocuments).where(where);
  return { total: n, items: rows };
}
export async function listRiders(o: { q?: string; status?: string; limit: number; offset: number }) {
  const conds = [];
  if (o.status) conds.push(eq(riders.onboardingStatus, o.status));
  if (o.q) {
    const like = `%${o.q.replace(/[%_]/g, "")}%`;
    conds.push(or(ilike(riders.fullName, like), ilike(riders.phone, like))!);
  }
  const where = conds.length ? and(...conds) : undefined;
  const rows = await db
    .select({ r: riders, a: riderAvailability })
    .from(riders)
    .leftJoin(riderAvailability, eq(riderAvailability.riderId, riders.id))
    .where(where)
    .orderBy(desc(riders.createdAt))
    .limit(o.limit)
    .offset(o.offset);
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(riders).where(where);
  return {
    total: n,
    items: rows.map(({ r, a }) => ({
      id: r.id, fullName: r.fullName, phone: maskPhone(r.phone), city: r.city, vehicleType: r.vehicleType,
      onboardingStatus: r.onboardingStatus, availability: a?.status ?? "OFFLINE", submittedAt: r.submittedAt, createdAt: r.createdAt,
    })),
  };
}

export async function getRiderAdmin(id: string, canSeeFullPhone: boolean) {
  const [r] = await db.select().from(riders).where(eq(riders.id, id)).limit(1);
  if (!r) throw E.notFound("Rider not found");
  const docs = await db.select().from(riderDocuments).where(eq(riderDocuments.riderId, id)).orderBy(desc(riderDocuments.createdAt));
  const [a] = await db.select().from(riderAvailability).where(eq(riderAvailability.riderId, id));
  const tasks = await db
    .select({ id: deliveryTasks.id, orderRef: deliveryTasks.orderRef, restaurantName: deliveryTasks.restaurantName, status: deliveryTasks.status, createdAt: deliveryTasks.createdAt, deliveredAt: deliveryTasks.deliveredAt })
    .from(deliveryTasks).where(eq(deliveryTasks.riderId, id)).orderBy(desc(deliveryTasks.createdAt)).limit(25);
  const tickets = await db.select().from(supportTickets).where(eq(supportTickets.riderId, id)).orderBy(desc(supportTickets.createdAt)).limit(20);
  const vehicleChanges = await db.select().from(riderVehicleChangeRequests).where(eq(riderVehicleChangeRequests.riderId, id)).orderBy(desc(riderVehicleChangeRequests.createdAt)).limit(10);
  const trainingProgress = await db.select().from(riderTrainingProgress).where(and(eq(riderTrainingProgress.riderId, id), eq(riderTrainingProgress.version, r.trainingVersion ?? "")));
  const areas = await db.select({ id: serviceAreas.id, name: serviceAreas.name, city: serviceAreas.city }).from(serviceAreas);
  return {
    rider: {
      id: r.id, fullName: r.fullName, phone: canSeeFullPhone ? r.phone : maskPhone(r.phone), address: r.address, city: r.city,
      emergencyName: r.emergencyName, emergencyPhone: canSeeFullPhone ? r.emergencyPhone : r.emergencyPhone ? maskPhone(r.emergencyPhone) : null,
      vehicleType: r.vehicleType, vehicleRegistration: r.vehicleRegistration, onboardingStatus: r.onboardingStatus, statusReason: r.statusReason,
      bank: r.bankAccountLast4 ? { holder: r.bankHolder, last4: r.bankAccountLast4, ifsc: r.bankIfsc } : null,
      training: { completed: r.trainingVersion === RIDER_TRAINING_VERSION, version: r.trainingVersion, score: r.trainingScore, completedAt: r.trainingCompletedAt },
      serviceAreaId: r.serviceAreaId, submittedAt: r.submittedAt, termsAcceptedAt: r.termsAcceptedAt, createdAt: r.createdAt,
    },
    availability: a ?? null,
    documents: docs.map((d) => ({ id: d.id, kind: d.kind, mime: d.mime, status: d.status, reason: d.reviewReason, createdAt: d.createdAt })),
    tasks,
    tickets,
    vehicleChanges,
    trainingProgress,
    serviceAreas: areas,
  };
}

export async function reviewDocument(admin: { adminId: string }, riderId: string, docId: string, status: "VERIFIED" | "REJECTED", reason?: string) {
  if (status === "REJECTED" && !reason) throw E.unprocessable("REASON_REQUIRED", "A reason is required to reject a document");
  const updated = await db
    .update(riderDocuments)
    .set({ status, reviewReason: reason ?? null, reviewedBy: admin.adminId, reviewedAt: new Date() })
    .where(and(eq(riderDocuments.id, docId), eq(riderDocuments.riderId, riderId), sql`${riderDocuments.status} in ('PENDING','VERIFIED','REJECTED')`))
    .returning();
  if (!updated.length) throw E.notFound("Document not found");
  await audit(db, { actorType: "ADMIN", actorId: admin.adminId, action: `document.${status.toLowerCase()}`, entityType: "rider_document", entityId: docId, payload: { riderId, reason } });
}

export async function readDocumentFile(admin: { adminId: string }, riderId: string, docId: string, ip: string) {
  const [d] = await db.select().from(riderDocuments).where(and(eq(riderDocuments.id, docId), eq(riderDocuments.riderId, riderId))).limit(1);
  if (!d) throw E.notFound();
  const buf = await getPrivateFile(d.storageKey);
  await audit(db, { actorType: "ADMIN", actorId: admin.adminId, action: "document.viewed", entityType: "rider_document", entityId: docId, ip, payload: { riderId, kind: d.kind } });
  return { buf, mime: d.mime };
}

export type ReviewAction = "approve" | "reject" | "suspend" | "reactivate" | "deactivate";

export async function reviewRider(admin: { adminId: string }, riderId: string, action: ReviewAction, input: { reason?: string; serviceAreaId?: string }, ip: string) {
  const needReason = ["reject", "suspend", "deactivate"].includes(action);
  if (needReason && !input.reason?.trim()) throw E.unprocessable("REASON_REQUIRED", "A reason is required");
  const rules: Record<ReviewAction, { from: string[]; to: string }> = {
    approve: { from: ["PENDING_VERIFICATION"], to: "APPROVED" },
    reject: { from: ["PENDING_VERIFICATION"], to: "REJECTED" },
    suspend: { from: ["APPROVED"], to: "SUSPENDED" },
    reactivate: { from: ["SUSPENDED"], to: "APPROVED" },
    deactivate: { from: ["APPROVED", "SUSPENDED", "PENDING_VERIFICATION", "REJECTED", "REGISTRATION_INCOMPLETE"], to: "DEACTIVATED" },
  };
  const rule = rules[action];

  await db.transaction(async (tx) => {
    const [r] = await tx.select().from(riders).where(eq(riders.id, riderId)).for("update");
    if (!r) throw E.notFound("Rider not found");
    if (!rule.from.includes(r.onboardingStatus)) throw E.conflict("INVALID_TRANSITION", `Cannot ${action} a rider who is ${r.onboardingStatus}`);
    const [av] = await tx.select().from(riderAvailability).where(eq(riderAvailability.riderId, riderId)).for("update");
    if (["suspend", "deactivate"].includes(action) && av && !["OFFLINE", "AVAILABLE", "TEMPORARILY_UNAVAILABLE"].includes(av.status)) {
      throw E.conflict("ACTIVE_DELIVERY", "Rider has an active delivery. Reassign or complete it first.");
    }
    let serviceAreaId = r.serviceAreaId;
    if (action === "approve") {
      if (r.trainingVersion !== RIDER_TRAINING_VERSION) throw E.unprocessable("TRAINING_REQUIRED", "Rider must complete the current safety training before approval");
      const docs = await tx.select().from(riderDocuments).where(and(eq(riderDocuments.riderId, riderId), eq(riderDocuments.status, "VERIFIED")));
      const verified = new Set(docs.map((d) => d.kind));
      const needed: DocumentKind[] = [...REQUIRED_DOCUMENTS, ...(r.vehicleType && r.vehicleType !== "BICYCLE" ? VEHICLE_DOCUMENTS : [])];
      const missing = needed.filter((k) => !verified.has(k));
      if (missing.length) throw E.unprocessable("DOCUMENTS_NOT_VERIFIED", "Verify all required documents before approval", { missing });
      serviceAreaId = input.serviceAreaId ?? r.serviceAreaId;
      if (!serviceAreaId) {
        const [a] = await tx.select().from(serviceAreas).where(and(eq(serviceAreas.status, "ACTIVE"), ilike(serviceAreas.city, r.city ?? ""))).limit(1);
        serviceAreaId = a?.id ?? null;
      }
      if (!serviceAreaId) throw E.unprocessable("SERVICE_AREA_REQUIRED", "Select an operating service area for this rider");
    }
    await tx
      .update(riders)
      .set({ onboardingStatus: rule.to, statusReason: input.reason ?? null, serviceAreaId, reviewedBy: admin.adminId, reviewedAt: new Date(), updatedAt: new Date() })
      .where(eq(riders.id, riderId));
    if (["suspend", "deactivate"].includes(action)) {
      await tx.update(riderSessions).set({ revokedAt: new Date() }).where(eq(riderSessions.riderId, riderId));
      await tx.update(riderAvailability).set({ status: "OFFLINE", statusChangedAt: new Date(), onlineSince: null }).where(eq(riderAvailability.riderId, riderId));
    }
    await audit(tx, { actorType: "ADMIN", actorId: admin.adminId, action: `rider.${action}`, entityType: "rider", entityId: riderId, ip, payload: { reason: input.reason, serviceAreaId } });
    await notify(tx, {
      recipientType: "RIDER", recipientId: riderId, kind: "ACCOUNT_UPDATE",
      title: { approve: "You're approved 🎉", reject: "Application needs changes", suspend: "Account suspended", reactivate: "Account reactivated", deactivate: "Account deactivated" }[action],
      body: input.reason ?? (action === "approve" ? "You can now go online and start receiving deliveries." : "Your account status changed."),
    });
  });
}

export async function adminList() {
  return db.select({ id: adminUsers.id, name: adminUsers.name, email: adminUsers.email, role: adminUsers.role }).from(adminUsers);
}
