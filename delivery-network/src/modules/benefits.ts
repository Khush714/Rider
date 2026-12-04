import { and, desc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { riderBenefitEnrollments, riderBenefitPrograms, riders } from "@/db/schema";
import { E } from "@/lib/http";
import { maskPhone } from "@/lib/crypto";
import { audit, notify } from "./core";

type Admin = { adminId: string };
type BenefitInput = {
  name: string;
  kind: "INSURANCE" | "VEHICLE_RENTAL" | "MEDICAL" | "OTHER";
  providerName?: string | null;
  description: string;
  eligibility: string;
  contactUrl?: string | null;
  contactPhone?: string | null;
  status: "ACTIVE" | "PAUSED" | "CLOSED";
};

export async function riderBenefits(riderId: string) {
  const [programs, enrollments] = await Promise.all([
    db.select().from(riderBenefitPrograms).where(sql`${riderBenefitPrograms.status} <> 'CLOSED'`).orderBy(riderBenefitPrograms.name),
    db.select().from(riderBenefitEnrollments).where(eq(riderBenefitEnrollments.riderId, riderId)).orderBy(desc(riderBenefitEnrollments.createdAt)),
  ]);
  const latestEnrollment = new Map<string, (typeof enrollments)[number]>();
  for (const enrollment of enrollments) if (!latestEnrollment.has(enrollment.benefitId)) latestEnrollment.set(enrollment.benefitId, enrollment);
  return programs.map((program) => {
    const enrollment = latestEnrollment.get(program.id);
    return {
    id: program.id, name: program.name, kind: program.kind, providerName: program.providerName,
    description: program.description, eligibility: program.eligibility, contactUrl: program.contactUrl,
    contactPhone: program.contactPhone,
    status: program.status, enrollment: enrollment ? { id: enrollment.id, status: enrollment.status, riderNote: enrollment.riderNote, adminNote: enrollment.adminNote, createdAt: enrollment.createdAt } : null,
    };
  });
}

export async function requestBenefit(riderId: string, benefitId: string, note?: string) {
  return db.transaction(async (tx) => {
    const [rider] = await tx.select({ status: riders.onboardingStatus }).from(riders).where(eq(riders.id, riderId)).for("update");
    if (!rider || rider.status !== "APPROVED") throw E.forbidden("Benefits are available to approved riders");
    const [program] = await tx.select().from(riderBenefitPrograms).where(and(eq(riderBenefitPrograms.id, benefitId), eq(riderBenefitPrograms.status, "ACTIVE")));
    if (!program) throw E.notFound("Benefit program not found");
    const [open] = await tx.select().from(riderBenefitEnrollments).where(and(
      eq(riderBenefitEnrollments.riderId, riderId),
      eq(riderBenefitEnrollments.benefitId, benefitId),
      sql`${riderBenefitEnrollments.status} in ('REQUESTED','CONTACTED','ENROLLED')`,
    ));
    if (open) throw E.conflict("BENEFIT_REQUEST_EXISTS", "You already have an active request for this benefit");
    const [enrollment] = await tx.insert(riderBenefitEnrollments).values({ riderId, benefitId, riderNote: note?.trim() || null }).returning();
    await audit(tx, { actorType: "RIDER", actorId: riderId, action: "benefit.requested", entityType: "benefit_enrollment", entityId: enrollment.id, payload: { benefitId } });
    await notify(tx, { recipientType: "ADMIN", recipientId: "ops", kind: "ADMIN_ALERT", title: "Rider benefit request", body: `${program.name} enrollment requested`, data: { enrollmentId: enrollment.id } });
    return { id: enrollment.id, status: enrollment.status };
  });
}

export async function adminBenefitPrograms() {
  return db.select().from(riderBenefitPrograms).orderBy(riderBenefitPrograms.name);
}

export async function saveBenefitProgram(admin: Admin, id: string | null, input: BenefitInput) {
  if (input.contactUrl && !/^https:\/\//i.test(input.contactUrl)) throw E.unprocessable("HTTPS_REQUIRED", "Benefit contact links must use HTTPS");
  const values = {
    name: input.name.trim(), kind: input.kind, providerName: input.providerName?.trim() || null,
    description: input.description.trim(), eligibility: input.eligibility.trim(),
    contactUrl: input.contactUrl?.trim() || null, contactPhone: input.contactPhone?.trim() || null,
    status: input.status, updatedAt: new Date(),
  };
  const [program] = id
    ? await db.update(riderBenefitPrograms).set(values).where(eq(riderBenefitPrograms.id, id)).returning()
    : await db.insert(riderBenefitPrograms).values({ ...values, createdBy: admin.adminId }).returning();
  if (!program) throw E.notFound("Benefit program not found");
  await audit(db, { actorType: "ADMIN", actorId: admin.adminId, action: id ? "benefit.updated" : "benefit.created", entityType: "benefit_program", entityId: program.id, payload: { kind: program.kind, status: program.status } });
  return program;
}

export async function adminBenefitRequests(status?: string) {
  const rows = await db.select({
    enrollment: riderBenefitEnrollments, riderName: riders.fullName, phone: riders.phone,
    benefitName: riderBenefitPrograms.name, benefitKind: riderBenefitPrograms.kind,
  }).from(riderBenefitEnrollments)
    .innerJoin(riders, eq(riders.id, riderBenefitEnrollments.riderId))
    .innerJoin(riderBenefitPrograms, eq(riderBenefitPrograms.id, riderBenefitEnrollments.benefitId))
    .where(status ? eq(riderBenefitEnrollments.status, status) : undefined)
    .orderBy(desc(riderBenefitEnrollments.updatedAt)).limit(200);
  return rows.map(({ enrollment, phone, ...row }) => ({ ...enrollment, ...row, phone: maskPhone(phone) }));
}

export async function updateBenefitRequest(admin: Admin, id: string, status: "CONTACTED" | "ENROLLED" | "DECLINED" | "CLOSED", note?: string) {
  return db.transaction(async (tx) => {
    const [current] = await tx.select().from(riderBenefitEnrollments).where(eq(riderBenefitEnrollments.id, id)).for("update");
    if (!current) throw E.notFound("Benefit request not found");
    const transitions: Record<string, string[]> = {
      REQUESTED: ["CONTACTED", "ENROLLED", "DECLINED", "CLOSED"],
      CONTACTED: ["CONTACTED", "ENROLLED", "DECLINED", "CLOSED"],
      ENROLLED: ["ENROLLED", "CLOSED"],
    };
    if (!transitions[current.status]?.includes(status)) throw E.conflict("BENEFIT_REQUEST_FINAL", "This benefit request cannot transition from its current status");
    if (!note?.trim() && status === "DECLINED") throw E.unprocessable("NOTE_REQUIRED", "Add a reason before declining a request");
    const [updated] = await tx.update(riderBenefitEnrollments).set({ status, adminNote: note?.trim() || null, decidedBy: admin.adminId, updatedAt: new Date() }).where(eq(riderBenefitEnrollments.id, id)).returning();
    await audit(tx, { actorType: "ADMIN", actorId: admin.adminId, action: "benefit.request_updated", entityType: "benefit_enrollment", entityId: id, payload: { status } });
    await notify(tx, { recipientType: "RIDER", recipientId: current.riderId, kind: "BENEFIT_UPDATE", title: "Benefit request updated", body: `Your benefit request is ${status.toLowerCase().replace(/_/g, " ")}.`, data: { enrollmentId: id } });
    return { id: updated.id, status: updated.status };
  });
}
