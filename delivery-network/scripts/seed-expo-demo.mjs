// Local-demo seed for the Expo rider app.
// Approves one rider so the mobile app can go online without the full admin review flow,
// relaxes the two pickup/completion gates the simplified mobile build cannot satisfy,
// and drops in one demo offer so the end-to-end flow can be exercised.
// Usage: node scripts/seed-expo-demo.mjs [phone]   (default +919876543210)
import dotenv from "dotenv";
import pg from "pg";

dotenv.config({ path: ".env.local" });

const phone = process.argv[2] ?? "+919876543210";
const client = new pg.Client({
  connectionString: process.env.DATABASE_URL ?? "postgresql://postgres:postgres@127.0.0.1:5432/savour_delivery",
});

await client.connect();
try {
  const { rows: areas } = await client.query("select id, name from delivery_service_areas where status = 'ACTIVE' order by created_at limit 1");
  if (!areas.length) throw new Error("No active service area. Start the Next.js app once so ensureBaseline() seeds Bharuch.");
  const area = areas[0];

  const { rows } = await client.query(
    `insert into delivery_riders
       (phone, full_name, address, city, emergency_name, emergency_phone, vehicle_type,
        onboarding_status, service_area_id, terms_accepted_at, terms_version, location_consent_at, submitted_at, reviewed_at)
     values ($1, 'Demo Rider', 'Demo address, Bharuch', 'Bharuch', 'Demo Contact', '+919876543211', 'BICYCLE',
        'APPROVED', $2, now(), '2026-01', now(), now(), now())
     on conflict (phone) do update set
        full_name = excluded.full_name,
        address = excluded.address,
        city = excluded.city,
        emergency_name = excluded.emergency_name,
        emergency_phone = excluded.emergency_phone,
        vehicle_type = excluded.vehicle_type,
        onboarding_status = 'APPROVED',
        status_reason = null,
        service_area_id = excluded.service_area_id,
        terms_accepted_at = coalesce(delivery_riders.terms_accepted_at, now()),
        terms_version = '2026-01',
        location_consent_at = coalesce(delivery_riders.location_consent_at, now()),
        submitted_at = coalesce(delivery_riders.submitted_at, now()),
        reviewed_at = now(),
        updated_at = now()
     returning id, phone, full_name, onboarding_status, service_area_id`,
    [phone, area.id],
  );
  const rider = rows[0];

  await client.query("insert into rider_availability (rider_id, status) values ($1, 'OFFLINE') on conflict (rider_id) do nothing", [rider.id]);
  await client.query(
    `update delivery_configuration
       set value = coalesce(value, '{}'::jsonb) || '{"requireProofPhoto":false,"requireReadyForPickup":false}'::jsonb, updated_at = now()
     where key = 'dispatch'`,
  );

  const { rows: live } = await client.query(
    "select 1 from delivery_assignments where rider_id = $1 and status in ('OFFERED','ACCEPTED') limit 1",
    [rider.id],
  );
  if (!live.length) {
    const stamp = Date.now().toString(36).toUpperCase();
    const { rows: taskRows } = await client.query(
      `insert into delivery_tasks
         (marketplace_order_id, order_ref, restaurant_id, restaurant_name, pickup_lat, pickup_lng, pickup_address,
          pickup_notes, drop_lat, drop_lng, drop_address, drop_area, drop_instructions, customer_name, customer_phone_enc,
          status, service_area_id, payment_mode, cod_amount_paise, customer_fee_paise, item_count, distance_m, rider_id,
          otp_version, otp_issued_at, ready_at, ready_confirmed_at, source, created_at, updated_at)
       values ($1, $2, 'demo-merchant', 'Savour Demo Kitchen', 21.7051, 72.9959, 'Station Road, Bharuch',
          'Collect at the counter', 21.7150, 73.0050, '12, Demo Residency, Bharuch', 'Bharuch City', 'Call on arrival',
          'Demo Customer', 'v1.demo', 'OFFERED', $3, 'COD', 24900, 0, 2, 1600, $4,
          1, now(), now(), now(), 'DEMO', now(), now())
       returning id`,
      [`demo-${stamp}`, `SAV-${stamp.slice(-4)}`, area.id, rider.id],
    );
    const task = taskRows[0];
    const { rows: assignRows } = await client.query(
      `insert into delivery_assignments
         (task_id, rider_id, status, source, expires_at, pickup_distance_m, est_compensation_paise, created_by)
       values ($1, $2, 'OFFERED', 'DISPATCH', now() + interval '24 hours', 800, 4500, 'DEMO')
       returning id`,
      [task.id, rider.id],
    );
    await client.query("update delivery_tasks set current_assignment_id = $1 where id = $2", [assignRows[0].id, task.id]);
    console.log(`Demo offer created: order ${`SAV-${stamp.slice(-4)}`} (assignment ${assignRows[0].id})`);
  } else {
    console.log("Rider already has an open offer/active delivery; skipped demo offer.");
  }

  console.log(`Demo rider ready: ${rider.phone} (${rider.id}) in ${area.name}, status=${rider.onboarding_status}`);
  console.log("OTP login: request a code, then use the devCode returned by the API.");
} finally {
  await client.end();
}
