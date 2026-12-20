import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { riderTrainingProgress, riders } from "@/db/schema";
import { RIDER_TRAINING_VERSION } from "@/lib/constants";
import { E, parse } from "@/lib/http";
import { audit } from "./core";

const questions = [
  { id: "address_privacy", text: "When can you view the customer's full delivery address?", options: ["As soon as an offer arrives", "After pickup is confirmed", "Only after delivery"] },
  { id: "delivery_code", text: "What should you do if the customer cannot provide the delivery OTP?", options: ["Mark delivered anyway", "Ask support and follow the exception flow", "Share your own OTP"] },
  { id: "location_privacy", text: "When does Savour collect your rider location?", options: ["Only while online or on a delivery", "All the time, including when offline", "Only when the app is open"] },
  { id: "cash_collection", text: "For a cash-on-delivery order, what should you record?", options: ["The amount shown for the order, accurately collected", "Any amount the customer offers", "Nothing; COD is handled by the restaurant"] },
  { id: "safety_first", text: "What is the right response to an immediate safety emergency?", options: ["Continue the delivery first", "Use emergency help and report the incident", "Wait until the next shift"] },
] as const;

const answerKey: Record<(typeof questions)[number]["id"], number> = {
  address_privacy: 1,
  delivery_code: 1,
  location_privacy: 0,
  cash_collection: 0,
  safety_first: 1,
};

const answerSchema = z.record(z.string(), z.number().int().min(0).max(4));

export async function getRiderTraining(riderId: string) {
  const [rider] = await db.select({ trainingVersion: riders.trainingVersion, trainingScore: riders.trainingScore }).from(riders).where(eq(riders.id, riderId));
  if (!rider) throw E.notFound("Rider not found");
  const lessons = [
    { id: "privacy", title: "Protect customer information", body: "Customer address and contact details are private. Use them only to complete the assigned delivery." },
    { id: "delivery", title: "Delivery confirmation", body: "Confirm the correct order at pickup and only mark a delivery complete after handing the order to the customer." },
    { id: "location-cash", title: "Location and cash", body: "Location sharing is limited to online/active delivery time. For COD, collect and record the exact amount shown." },
    { id: "safety", title: "Safety and support", body: "Stop in a safe place, use emergency services when needed, and report delivery or safety issues through Help & safety." },
  ];
  const progressRows = await db.select({ lessonId: riderTrainingProgress.lessonId })
    .from(riderTrainingProgress).where(and(eq(riderTrainingProgress.riderId, riderId), eq(riderTrainingProgress.version, RIDER_TRAINING_VERSION)));
  const completedLessons = new Set(progressRows.map((r) => r.lessonId));
  return {
    version: RIDER_TRAINING_VERSION,
    requiredToSubmit: true,
    passScore: 4,
    completed: rider.trainingVersion === RIDER_TRAINING_VERSION,
    score: rider.trainingVersion === RIDER_TRAINING_VERSION ? rider.trainingScore : null,
    lessons: lessons.map((lesson) => ({ ...lesson, completed: completedLessons.has(lesson.id) })),
    completedLessons: completedLessons.size,
    questions: questions.map(({ id, text, options }) => ({ id, text, options })),
  };
}

export async function completeRiderTrainingLesson(riderId: string, lessonId: string) {
  const validLessons = ["privacy", "delivery", "location-cash", "safety"];
  if (!validLessons.includes(lessonId)) throw E.badRequest("Unknown training lesson");
  const [created] = await db.insert(riderTrainingProgress).values({ riderId, version: RIDER_TRAINING_VERSION, lessonId }).onConflictDoNothing().returning();
  if (created) await audit(db, { actorType: "RIDER", actorId: riderId, action: "rider.training_lesson_completed", entityType: "rider", entityId: riderId, payload: { version: RIDER_TRAINING_VERSION, lessonId } });
  const [count] = await db.select({ n: sql<number>`count(*)::int` }).from(riderTrainingProgress)
    .where(and(eq(riderTrainingProgress.riderId, riderId), eq(riderTrainingProgress.version, RIDER_TRAINING_VERSION)));
  return { completedLessons: count.n };
}

export async function completeRiderTraining(riderId: string, input: unknown) {
  const answers = parse(answerSchema, input);
  const expected = new Set(questions.map((q) => q.id));
  if (Object.keys(answers).length !== questions.length || Object.keys(answers).some((id) => !expected.has(id as (typeof questions)[number]["id"]))) {
    throw E.badRequest("Answer every training question exactly once");
  }
  const score = questions.reduce((n, q) => n + (answers[q.id] === answerKey[q.id] ? 1 : 0), 0);
  if (score < 4) throw E.unprocessable("TRAINING_RETRY_REQUIRED", `Training score ${score}/${questions.length}. Review the lessons and try again.`, { score, passScore: 4 });

  const [rider] = await db.select({ onboardingStatus: riders.onboardingStatus, trainingVersion: riders.trainingVersion, trainingScore: riders.trainingScore }).from(riders).where(eq(riders.id, riderId));
  if (!rider) throw E.notFound("Rider not found");
  if (!["REGISTRATION_INCOMPLETE", "REJECTED"].includes(rider.onboardingStatus)) throw E.conflict("TRAINING_LOCKED", "Training can only be completed before application submission");
  if (rider.trainingVersion === RIDER_TRAINING_VERSION) return { completed: true, score: rider.trainingScore, passScore: 4, version: RIDER_TRAINING_VERSION, replayed: true };

  const completedAt = new Date();
  await db.update(riders).set({ trainingCompletedAt: completedAt, trainingVersion: RIDER_TRAINING_VERSION, trainingScore: score, updatedAt: completedAt }).where(eq(riders.id, riderId));
  await audit(db, { actorType: "RIDER", actorId: riderId, action: "rider.training_completed", entityType: "rider", entityId: riderId, payload: { version: RIDER_TRAINING_VERSION, score } });
  return { completed: true, score, passScore: 4, version: RIDER_TRAINING_VERSION, replayed: false };
}
