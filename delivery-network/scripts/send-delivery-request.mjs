#!/usr/bin/env node
/**
 * Acts as the Savour Marketplace: sends an HMAC-signed delivery request (contract v1) to the Delivery Network.
 *   MARKETPLACE_WEBHOOK_SECRET=... node scripts/send-delivery-request.mjs <orderId> [baseUrl]
 * Uses real coordinates inside the Bharuch service area. The Marketplace order id must be a real order.
 */
import crypto from "node:crypto";
const [orderId, base = "http://localhost:3000"] = process.argv.slice(2);
const secret = process.env.MARKETPLACE_WEBHOOK_SECRET;
if (!orderId || !secret) { console.error("usage: MARKETPLACE_WEBHOOK_SECRET=... node scripts/send-delivery-request.mjs <orderId> [baseUrl]"); process.exit(1); }
const body = JSON.stringify({
  eventId: `evt-${orderId}-${Date.now()}`, version: 1, marketplaceOrderId: orderId, orderRef: `SVR-${orderId.slice(-5).toUpperCase()}`,
  restaurant: { id: process.env.RESTAURANT_ID ?? "rest-demo-1", name: process.env.RESTAURANT_NAME ?? "Restaurant", address: process.env.RESTAURANT_ADDRESS ?? "Bharuch", lat: Number(process.env.RESTAURANT_LAT ?? 21.7060), lng: Number(process.env.RESTAURANT_LNG ?? 72.9970) },
  dropoff: { address: process.env.DROP_ADDRESS ?? "Customer address", area: process.env.DROP_AREA ?? "Bharuch", lat: Number(process.env.DROP_LAT ?? 21.7150), lng: Number(process.env.DROP_LNG ?? 73.0050), customerName: process.env.CUSTOMER_NAME ?? "Customer", customerPhone: process.env.CUSTOMER_PHONE ?? "9825000000" },
  preparationMinutes: Number(process.env.PREP_MINUTES ?? 10), payment: { mode: "PREPAID", codAmountPaise: 0 }, customerDeliveryFeePaise: 4000, tipPaise: 0, itemCount: 2, autoDispatch: true,
});
const path = "/api/integration/marketplace/deliveries";
const ts = String(Math.floor(Date.now() / 1000));
const sig = crypto.createHmac("sha256", secret).update(`${ts}.POST.${path}..${body}`).digest("hex");
const res = await fetch(base + path, { method: "POST", headers: { "content-type": "application/json", "x-savour-timestamp": ts, "x-savour-signature": sig }, body });
console.log(res.status, JSON.stringify(await res.json(), null, 2));
