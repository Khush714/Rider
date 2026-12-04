import { z } from "zod";
import { Reply, makeRouter, parse, route } from "@/lib/http";
import { authenticateIntegration, type IntegrationAuth } from "@/modules/auth";
import {
  createDelivery, customerView, deliveryEligibility, getTaskByOrder, marketplaceCancel, merchantConfirmHandover, merchantEscalate, merchantGet,
  merchantList, merchantMarkReady, merchantRequestDelivery, refreshDeliveryOtp,
} from "@/modules/marketplace";

type A = IntegrationAuth;
const mp = { perm: "marketplace" } as const;
const mc = { perm: "merchant" } as const;
const restaurant = (a: A) => a.restaurantId as string;

/**
 * Service-to-service API. Every request is HMAC-signed (see docs/API.md).
 *  marketplace/*  → Savour Marketplace (authoritative for orders & payments)
 *  merchant/*     → Savour Merchant, hard-scoped to the signed restaurant id
 */
const routes = [
  route<A>("POST", "marketplace/deliveries", async (c) => {
    const { task, replayed } = await createDelivery(c.body, "MARKETPLACE", { type: "MARKETPLACE" }, c.ip);
    const view = await customerView(task, { includeOtp: false, includeCoords: false });
    return new Reply({ ...view, replayed }, replayed ? 200 : 201);
  }, mp),
  route<A>("GET", "marketplace/eligibility", async (c) => deliveryEligibility({
    lat: Number(c.query.get("lat")), lng: Number(c.query.get("lng")), dropLat: Number(c.query.get("dropLat")), dropLng: Number(c.query.get("dropLng")),
  }), mp),
  route<A>("GET", "marketplace/deliveries/:orderId", async (c) => customerView(await getTaskByOrder(c.params.orderId), { includeOtp: true, includeCoords: true }), mp),
  route<A>("POST", "marketplace/deliveries/:orderId/cancel", async (c) => {
    const b = parse(z.object({ reason: z.string().min(2).max(300) }), c.body);
    return customerView(await marketplaceCancel(c.params.orderId, b.reason, c.ip), { includeOtp: false, includeCoords: false });
  }, mp),
  route<A>("POST", "marketplace/deliveries/:orderId/otp/refresh", async (c) => customerView(await refreshDeliveryOtp(c.params.orderId), { includeOtp: true, includeCoords: false }), mp),

  route<A>("GET", "merchant/deliveries", async (c) => merchantList(restaurant(c.auth), 50, c.query.get("active") !== "false"), mc),
  route<A>("GET", "merchant/deliveries/:orderId", async (c) => merchantGet(restaurant(c.auth), c.params.orderId), mc),
  route<A>("POST", "merchant/deliveries/:orderId/ready", async (c) => merchantMarkReady(restaurant(c.auth), c.params.orderId), mc),
  route<A>("POST", "merchant/deliveries/:orderId/request", async (c) => merchantRequestDelivery(restaurant(c.auth), c.params.orderId), mc),
  route<A>("POST", "merchant/deliveries/:orderId/handover", async (c) => merchantConfirmHandover(restaurant(c.auth), c.params.orderId), mc),
  route<A>("POST", "merchant/deliveries/:orderId/escalate", async (c) => merchantEscalate(restaurant(c.auth), c.params.orderId, parse(z.object({ note: z.string().min(3).max(500) }), c.body).note), mc),
];

export const integrationHandler = makeRouter<A>(routes, authenticateIntegration, "integration");
