import { eq } from "drizzle-orm";
import { riderAvailability, riderAvailabilityHistory, riderCurrentLocation } from "@/db/schema";
import { ACTIVE_AVAILABILITY, type AvailabilityStatus } from "@/lib/constants";
import type { Tx } from "./core";

/** Single place where rider availability changes. Locks the row, persists, records history. */
export async function setRiderStatusTx(
  tx: Tx,
  riderId: string,
  to: AvailabilityStatus,
  o: { reason: string; taskId?: string | null; activeTaskId?: string | null },
) {
  const [row] = await tx.select().from(riderAvailability).where(eq(riderAvailability.riderId, riderId)).for("update");
  if (!row) throw new Error("availability row missing");
  const from = row.status as AvailabilityStatus;
  const now = new Date();
  const wasActive = ACTIVE_AVAILABILITY.includes(from);
  // Honour "go offline after delivery" once the delivery ends.
  let target = to;
  if (to === "AVAILABLE" && row.goOfflineAfterTask) target = "OFFLINE";
  await tx
    .update(riderAvailability)
    .set({
      status: target,
      activeTaskId: ACTIVE_AVAILABILITY.includes(target) ? (o.activeTaskId ?? row.activeTaskId) : null,
      goOfflineAfterTask: target === "OFFLINE" ? false : row.goOfflineAfterTask,
      onlineSince: target === "OFFLINE" ? null : row.onlineSince ?? now,
      statusChangedAt: now,
      lastAssignmentEndedAt: wasActive && !ACTIVE_AVAILABILITY.includes(target) ? now : row.lastAssignmentEndedAt,
    })
    .where(eq(riderAvailability.riderId, riderId));
  if (from !== target) {
    await tx.insert(riderAvailabilityHistory).values({ riderId, fromStatus: from, toStatus: target, reason: o.reason, taskId: o.taskId ?? null });
  }
  if (target === "OFFLINE") {
    // Privacy: no location is retained as "current" for an offline rider.
    await tx.delete(riderCurrentLocation).where(eq(riderCurrentLocation.riderId, riderId));
  }
  return { from, to: target };
}
