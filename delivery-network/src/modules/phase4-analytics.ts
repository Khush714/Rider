import { db } from "@/db";
import { sql } from "drizzle-orm";
import { forecastCount, positioningRecommendation } from "@/lib/phase4-core";
import { getDispatchConfig } from "./config";

const IST = "Asia/Kolkata";

export async function demandForecast() {
  const rows = await db.execute(sql`
    SELECT area.id AS area_id, area.name AS area_name,
      count(DISTINCT (task.created_at AT TIME ZONE ${IST})::date)::int AS sample_days,
      count(task.id)::int AS total_orders
    FROM delivery_service_areas area
    LEFT JOIN delivery_tasks task ON task.service_area_id = area.id
      AND task.created_at > now() - interval '28 days'
      AND extract(dow FROM task.created_at AT TIME ZONE ${IST}) = extract(dow FROM now() AT TIME ZONE ${IST})
      AND extract(hour FROM task.created_at AT TIME ZONE ${IST}) = extract(hour FROM now() AT TIME ZONE ${IST})
    WHERE area.status = 'ACTIVE'
    GROUP BY area.id, area.name
    ORDER BY area.name`);
  const hour = Number((await db.execute(sql`SELECT extract(hour FROM now() AT TIME ZONE ${IST})::int AS hour`)).rows[0]?.hour ?? 0);
  return {
    timezone: IST,
    localHour: hour,
    lookbackDays: 28,
    areas: (rows.rows as { area_id: string; area_name: string; sample_days: number; total_orders: number }[]).map((row) => ({
      serviceAreaId: row.area_id,
      area: row.area_name,
      ...forecastCount(row.total_orders, row.sample_days),
    })),
  };
}

export async function riderPositioningRecommendations() {
  const rows = await db.execute(sql`
    SELECT area.id AS area_id, area.name AS area_name, area.center_lat, area.center_lng,
      (SELECT count(*)::int FROM delivery_tasks task
        WHERE task.service_area_id = area.id AND task.created_at > now() - interval '3 hours') AS recent_orders,
      (SELECT count(*)::int FROM delivery_riders rider
        JOIN rider_availability availability ON availability.rider_id = rider.id
        WHERE rider.service_area_id = area.id AND rider.onboarding_status = 'APPROVED' AND availability.status = 'AVAILABLE') AS available_riders
    FROM delivery_service_areas area
    WHERE area.status = 'ACTIVE'
    ORDER BY area.name`);
  return {
    recommendationsOnly: true,
    note: "Suggestions only; no rider is moved, contacted, or assigned by this endpoint.",
    basis: "Aggregated three-hour delivery volume and count of available riders per service area; no rider location history is read or returned.",
    areas: (rows.rows as { area_id: string; area_name: string; center_lat: number; center_lng: number; recent_orders: number; available_riders: number }[]).map((row) => ({
      serviceAreaId: row.area_id,
      area: row.area_name,
      center: { lat: row.center_lat, lng: row.center_lng },
      recentOrders: row.recent_orders,
      availableRiders: row.available_riders,
      ...positioningRecommendation(row.recent_orders, row.available_riders),
    })),
  };
}

export async function deliveryEfficiencyAnalytics() {
  const cfg = await getDispatchConfig();
  const result = await db.execute(sql`
    SELECT
      count(*) FILTER (WHERE task.status = 'DELIVERED')::int AS delivered,
      count(*) FILTER (WHERE task.status = 'DELIVERED' AND task.delivered_at <= task.created_at + (${cfg.slaMinutes}::int * interval '1 minute'))::int AS on_time,
      COALESCE(avg(extract(epoch FROM task.delivered_at - task.created_at) / 60) FILTER (WHERE task.status = 'DELIVERED'), 0)::float AS avg_delivery_minutes,
      COALESCE(avg(extract(epoch FROM task.picked_up_at - task.arrived_at) / 60) FILTER (WHERE task.picked_up_at IS NOT NULL AND task.arrived_at IS NOT NULL), 0)::float AS avg_pickup_wait_minutes,
      count(*) FILTER (WHERE task.status = 'DELIVERED' AND EXISTS (
        SELECT 1 FROM delivery_assignment_tasks member
        WHERE member.task_id = task.id
          AND (SELECT count(*) FROM delivery_assignment_tasks sibling WHERE sibling.assignment_id = member.assignment_id) > 1
      ))::int AS batched_deliveries
    FROM delivery_tasks task
    WHERE task.created_at > now() - interval '7 days'`);
  const row = result.rows[0] as { delivered: number; on_time: number; avg_delivery_minutes: number; avg_pickup_wait_minutes: number; batched_deliveries: number };
  return {
    periodDays: 7,
    delivered: row.delivered,
    batchedDeliveries: row.batched_deliveries,
    batchShare: row.delivered ? row.batched_deliveries / row.delivered : null,
    onTimeRate: row.delivered ? row.on_time / row.delivered : null,
    slaMinutes: cfg.slaMinutes,
    averageDeliveryMinutes: Math.round(row.avg_delivery_minutes * 10) / 10,
    averagePickupWaitMinutes: Math.round(row.avg_pickup_wait_minutes * 10) / 10,
    privacy: "Aggregated delivery metrics only; no rider identities or individual location history.",
  };
}
