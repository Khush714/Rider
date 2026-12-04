// Local development-only backend implementing the /rider/* contract in README.md.
// This is NOT production auth: any 10-digit number + the demo OTP below works.
import http from "node:http";
import crypto from "node:crypto";

const PORT = Number(process.env.PORT ?? 4001);
const DEMO_OTP = "123456";
const VALID_STATUS = new Set([
  "OFFLINE", "AVAILABLE", "ASSIGNED", "ARRIVING_AT_RESTAURANT",
  "AT_RESTAURANT", "PICKUP_CONFIRMED", "DELIVERING", "TEMPORARILY_UNAVAILABLE",
]);
const DOC_TYPES = new Set(["AADHAAR", "DRIVING_LICENCE", "VEHICLE_RC", "INSURANCE", "PROFILE_PHOTO"]);

const tokens = new Set();
const refreshToToken = new Map();
const riders = new Map(); // token -> demo rider state
let lastLocationCount = 0;

function send(res, status, body) {
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET,POST,PATCH,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type,Authorization,Idempotency-Key",
  });
  res.end(JSON.stringify(body));
}

function makeToken() {
  return crypto.randomBytes(24).toString("hex");
}

function bearer(req) {
  return (req.headers.authorization ?? "").replace(/^Bearer\s+/i, "");
}

function coreRider(rider) {
  return {
    id: rider.id,
    fullName: rider.fullName,
    onboarding: rider.onboarding,
    status: rider.status,
  };
}

function maskAccount(value) {
  const digits = String(value ?? "").replace(/\D/g, "");
  return digits ? `XXXX ${digits.slice(-4)}` : "";
}

function earningSummary(rider) {
  const today = new Date().toDateString();
  const todayEntries = rider.earnings.filter((e) => new Date(e.createdAt).toDateString() === today);
  const sum = (rows) => rows.reduce((total, e) => total + Number(e.totalPaise ?? 0), 0);
  return {
    todayPaise: sum(todayEntries),
    weekPaise: sum(rider.earnings),
    deliveriesToday: todayEntries.length,
    pendingPaise: sum(rider.earnings.filter((e) => e.status === "PENDING")),
    payablePaise: sum(rider.earnings.filter((e) => e.status === "PAYABLE")),
  };
}

function demoEarnings(now) {
  return [
    { id: "earn-demo-1", createdAt: new Date(now - 2 * 60 * 60_000).toISOString(), orderCode: "SV-4819", distanceKm: 4.2, minutes: 22, feePaise: 8900, incentivePaise: 1500, tipPaise: 2000, deductionPaise: 0, totalPaise: 12400, status: "PAYABLE" },
    { id: "earn-demo-2", createdAt: new Date(now - 5 * 60 * 60_000).toISOString(), orderCode: "SV-4807", distanceKm: 3.1, minutes: 18, feePaise: 7400, incentivePaise: 0, tipPaise: 0, deductionPaise: 500, totalPaise: 6900, status: "PENDING" },
  ];
}

function demoIncentives(now) {
  return [
    { id: "inc-demo-1", title: "Peak hour bonus", description: "Complete 8 deliveries before 9 PM", progress: 5, target: 8, bonusPaise: 20000, expiresAt: new Date(now + 3 * 60 * 60_000).toISOString() },
    { id: "inc-demo-2", title: "Weekend streak", description: "Deliver 20 orders this weekend", progress: 12, target: 20, bonusPaise: 30000, expiresAt: new Date(now + 2 * 24 * 60 * 60_000).toISOString() },
  ];
}

function demoCash(now) {
  return [
    { id: "cash-demo-1", createdAt: new Date(now - 2 * 60 * 60_000).toISOString(), orderCode: "SV-4819", duePaise: 24900, collectedPaise: 24900, status: "DEPOSITED", reference: "DEMO-UPI-1" },
    { id: "cash-demo-2", createdAt: new Date(now - 5 * 60 * 60_000).toISOString(), orderCode: "SV-4807", duePaise: 18900, collectedPaise: 17900, status: "SHORT" },
  ];
}

const server = http.createServer(async (req, res) => {
  if (req.method === "OPTIONS") return send(res, 204, {});
  const { pathname } = new URL(req.url ?? "/", `http://127.0.0.1:${PORT}`);

  let body = {};
  if (req.method === "POST" || req.method === "PATCH") {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString("utf8");
    if (raw) {
      try { body = JSON.parse(raw); }
      catch { return send(res, 400, { code: "BAD_JSON", message: "Invalid JSON body" }); }
    }
  }

  if (pathname === "/rider/auth/otp/request" && req.method === "POST") {
    if (typeof body.phone !== "string" || body.phone.length < 10) {
      return send(res, 400, { code: "BAD_PHONE", message: "A valid phone number is required." });
    }
    console.log(`[demo] OTP for ${body.phone}: ${DEMO_OTP}`);
    return send(res, 200, { ok: true, devCode: DEMO_OTP });
  }

  if (pathname === "/rider/auth/otp/verify" && req.method === "POST") {
    if (String(body.code ?? "") !== DEMO_OTP) {
      return send(res, 401, { code: "INVALID_OTP", message: `Incorrect code. Demo code is ${DEMO_OTP}.` });
    }
    const token = makeToken();
    const refreshToken = makeToken();
    tokens.add(token);
    refreshToToken.set(refreshToken, token);
    riders.set(token, {
      id: "demo-rider-1",
      fullName: "Demo Rider",
      onboarding: "APPROVED",
      status: "OFFLINE",
      phone: String(body.phone ?? ""),
      profile: {
        fullName: "Demo Rider",
        email: "demo@savour.example",
        city: "Bengaluru",
        vehicleType: "bike",
        vehicleNumber: "KA01AB1234",
        emergencyContact: "+919999999999",
      },
      documents: [],
      bank: null,
      offer: null,
      delivery: null,
      tickets: [],
      sos: [],
      earnings: demoEarnings(Date.now()),
      incentives: demoIncentives(Date.now()),
      cash: demoCash(Date.now()),
    });
    return send(res, 200, { token, refreshToken });
  }

  if (pathname === "/rider/auth/refresh" && req.method === "POST") {
    const refreshToken = String(body.refreshToken ?? "");
    const token = refreshToToken.get(refreshToken);
    if (!token || !tokens.has(token)) {
      return send(res, 401, { code: "INVALID_REFRESH", message: "Session expired — please sign in again." });
    }
    return send(res, 200, { token, refreshToken });
  }

  const token = bearer(req);
  if (!tokens.has(token)) {
    return send(res, 401, { code: "UNAUTHORIZED", message: "Sign in again to continue." });
  }
  const rider = riders.get(token);

  if (pathname === "/rider/auth/logout" && req.method === "POST") {
    const removeRefreshFor = (t) => {
      for (const [rt, mapped] of refreshToToken) if (mapped === t) refreshToToken.delete(rt);
    };
    if (body.all === true) {
      tokens.clear();
      refreshToToken.clear();
      riders.clear();
    } else {
      tokens.delete(token);
      riders.delete(token);
      removeRefreshFor(token);
    }
    return send(res, 200, { ok: true });
  }

  if (pathname === "/rider/me" && req.method === "GET") {
    return send(res, 200, coreRider(rider));
  }

  if (pathname === "/rider/profile" && req.method === "GET") {
    return send(res, 200, rider.profile);
  }

  if (pathname === "/rider/profile" && req.method === "PATCH") {
    const allowed = ["fullName", "email", "city", "vehicleType", "vehicleNumber", "emergencyContact"];
    for (const key of allowed) {
      if (typeof body[key] === "string") rider.profile[key] = body[key];
    }
    rider.fullName = rider.profile.fullName || rider.fullName;
    return send(res, 200, rider.profile);
  }

  if (pathname === "/rider/documents" && req.method === "GET") {
    return send(res, 200, rider.documents);
  }

  if (pathname === "/rider/documents/upload-url" && req.method === "POST") {
    const type = String(body.type ?? "").toUpperCase();
    if (!DOC_TYPES.has(type)) {
      return send(res, 400, { code: "BAD_DOC_TYPE", message: "Unknown document type." });
    }
    if (!rider.documents.some((d) => d.type === type)) {
      rider.documents.push({ id: crypto.randomUUID(), type, status: "PENDING" });
    }
    return send(res, 200, {
      uploadUrl: `http://127.0.0.1:${PORT}/demo-upload/${encodeURIComponent(type)}`,
    });
  }

  if (pathname === "/rider/bank" && req.method === "GET") {
    return send(res, 200, rider.bank);
  }

  if (pathname === "/rider/bank" && req.method === "POST") {
    rider.bank = {
      id: crypto.randomUUID(),
      accountHolder: String(body.accountHolder ?? ""),
      accountNumberMasked: maskAccount(body.accountNumber),
      ifsc: String(body.ifsc ?? "").toUpperCase(),
      upiId: String(body.upiId ?? ""),
      verificationStatus: "PENDING",
    };
    return send(res, 200, rider.bank);
  }

  if (pathname === "/rider/onboarding/submit" && req.method === "POST") {
    rider.onboarding = "PENDING";
    return send(res, 200, { ok: true, onboarding: rider.onboarding });
  }

  if (pathname === "/rider/support/tickets" && req.method === "GET") {
    return send(res, 200, rider.tickets);
  }

  if (pathname === "/rider/support/tickets" && req.method === "POST") {
    const ticket = {
      id: `TKT-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
      subject: String(body.subject ?? "Support request"),
      category: String(body.category ?? "Other"),
      body: String(body.body ?? ""),
      status: "OPEN",
      createdAt: new Date().toISOString(),
      ...(typeof body.linkedDeliveryId === "string" ? { linkedDeliveryId: body.linkedDeliveryId } : {}),
      messages: [],
    };
    rider.tickets.unshift(ticket);
    return send(res, 200, ticket);
  }

  const ticketMatch = pathname.match(/^\/rider\/support\/tickets\/([^/]+)(?:\/messages)?$/);
  if (ticketMatch && req.method === "GET" && !pathname.endsWith("/messages")) {
    const ticket = rider.tickets.find((t) => t.id === ticketMatch[1]);
    if (!ticket) return send(res, 404, { code: "NOT_FOUND", message: "Ticket not found." });
    return send(res, 200, ticket);
  }

  if (ticketMatch && req.method === "POST" && pathname.endsWith("/messages")) {
    const ticket = rider.tickets.find((t) => t.id === ticketMatch[1]);
    if (!ticket) return send(res, 404, { code: "NOT_FOUND", message: "Ticket not found." });
    const message = {
      id: `msg-${crypto.randomUUID()}`,
      from: "RIDER",
      body: String(body.body ?? ""),
      createdAt: new Date().toISOString(),
    };
    ticket.messages.push(message);
    return send(res, 200, { ok: true, message });
  }

  if (pathname === "/rider/sos" && req.method === "POST") {
    const event = {
      id: `SOS-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
      at: String(body.at ?? new Date().toISOString()),
      lat: typeof body.lat === "number" ? body.lat : undefined,
      lng: typeof body.lng === "number" ? body.lng : undefined,
      status: "ACKNOWLEDGED",
      callbackEtaMinutes: 5,
    };
    rider.sos.unshift(event);
    console.log(`[demo] SOS ${event.id} at ${event.lat},${event.lng}`);
    return send(res, 200, event);
  }

  if (pathname === "/rider/availability" && req.method === "POST") {
    if (!VALID_STATUS.has(body.status)) {
      return send(res, 400, { code: "BAD_STATUS", message: "Unknown availability status." });
    }
    rider.status = body.status;
    if (body.status === "AVAILABLE" && !rider.offer && !rider.delivery) {
      rider.offer = {
        id: `offer-${crypto.randomUUID()}`,
        restaurantName: "Demo Kitchen",
        pickupArea: "Indiranagar",
        pickupLat: 12.9719,
        pickupLng: 77.6412,
        dropArea: "Koramangala",
        pickupKm: 1.8,
        tripKm: 4.2,
        payoutPaise: 8900,
        expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
      };
    }
    return send(res, 200, coreRider(rider));
  }

  if (pathname === "/rider/location" && req.method === "POST") {
    const points = Array.isArray(body.points) ? body.points : [];
    lastLocationCount += points.length;
    return send(res, 200, {
      ok: true,
      ackIds: points.map((p) => p?.id).filter(Boolean),
      received: lastLocationCount,
    });
  }

  if (pathname === "/rider/offers/current" && req.method === "GET") {
    return send(res, 200, { offer: rider.offer });
  }

  if (pathname === "/rider/deliveries/active" && req.method === "GET") {
    return send(res, 200, { delivery: rider.delivery });
  }

  if (pathname === "/rider/earnings/summary" && req.method === "GET") {
    return send(res, 200, earningSummary(rider));
  }

  if (pathname === "/rider/earnings/history" && req.method === "GET") {
    return send(res, 200, rider.earnings);
  }

  if (pathname === "/rider/incentives" && req.method === "GET") {
    return send(res, 200, rider.incentives);
  }

  if (pathname === "/rider/cash-reconciliation" && req.method === "GET") {
    return send(res, 200, rider.cash);
  }

  if (/^\/rider\/offers\/[^/]+\/(accept|reject)$/.test(pathname) && req.method === "POST") {
    const accepted = pathname.endsWith("/accept");
    rider.offer = null;
    if (accepted) {
      rider.delivery = {
        id: `del-${crypto.randomUUID()}`,
        stage: "TO_RESTAURANT",
        orderCode: "SV-4821",
        restaurantName: "Demo Kitchen",
        restaurantAddress: "12, 100 Feet Road, Indiranagar",
        restaurantLat: 12.9719,
        restaurantLng: 77.6412,
        restaurantPhoneMasked: "+91 98XXX XX123",
        customerName: "Demo Customer",
        customerAddress: "42, 5th Block, Koramangala",
        customerLat: 12.9352,
        customerLng: 77.6245,
        customerPhoneMasked: "+91 99XXX XX456",
        instructions: "Leave at the door if no answer.",
        codPaise: 24900,
        exception: null,
      };
    }
    return send(res, 200, { ok: true, accepted });
  }

  if (/^\/rider\/deliveries\/[^/]+\/otp\/resend$/.test(pathname) && req.method === "POST") {
    return send(res, 200, { ok: true, resent: true });
  }

  if (/^\/rider\/deliveries\/[^/]+\/(arrived|pickup|complete)$/.test(pathname) && req.method === "POST") {
    if (!rider.delivery) return send(res, 404, { code: "NO_ACTIVE_DELIVERY", message: "No active delivery." });
    const action = pathname.split("/").pop();
    if (action === "arrived") rider.delivery.stage = "AT_RESTAURANT";
    if (action === "pickup") rider.delivery.stage = "TO_CUSTOMER";
    if (action === "complete") {
      const delivered = rider.delivery;
      rider.earnings.unshift({
        id: `earn-${crypto.randomUUID()}`,
        createdAt: new Date().toISOString(),
        orderCode: delivered.orderCode,
        distanceKm: 4.2,
        minutes: 23,
        feePaise: 8900,
        incentivePaise: 0,
        tipPaise: 0,
        deductionPaise: 0,
        totalPaise: 8900,
        status: "PENDING",
      });
      if (Number(delivered.codPaise ?? 0) > 0) {
        const collectedPaise = Math.max(0, Number(body.cash?.collectedPaise ?? body.collectedPaise ?? delivered.codPaise));
        rider.cash.unshift({
          id: `cash-${crypto.randomUUID()}`,
          createdAt: new Date().toISOString(),
          orderCode: delivered.orderCode,
          duePaise: Number(delivered.codPaise),
          collectedPaise,
          status: collectedPaise === Number(delivered.codPaise) ? "BALANCED" : collectedPaise > Number(delivered.codPaise) ? "EXCESS" : "SHORT",
          reference: `DEMO-${crypto.randomUUID().slice(0, 6).toUpperCase()}`,
        });
      }
      rider.delivery = null;
    }
    return send(res, 200, { ok: true });
  }

  if (/^\/rider\/deliveries\/[^/]+\/(not-ready|customer-unavailable|return-to-restaurant|problems|cash-reconciliation)$/.test(pathname) && req.method === "POST") {
    if (!rider.delivery) return send(res, 404, { code: "NO_ACTIVE_DELIVERY", message: "No active delivery." });
    const action = pathname.split("/").pop();
    if (action === "not-ready") {
      return send(res, 200, { ok: true, waitUntil: new Date(Date.now() + 5 * 60_000).toISOString() });
    }
    if (action === "customer-unavailable") {
      rider.delivery.exception = "CUSTOMER_UNAVAILABLE";
      return send(res, 200, { ok: true, returnRequired: true });
    }
    if (action === "return-to-restaurant") {
      rider.delivery = null;
      return send(res, 200, { ok: true });
    }
    if (action === "problems") {
      return send(res, 200, { ok: true, ticketId: `TKT-${crypto.randomUUID().slice(0, 8).toUpperCase()}` });
    }
    const duePaise = Math.max(0, Number(body.duePaise ?? rider.delivery.codPaise ?? 0));
    const collectedPaise = Math.max(0, Number(body.collectedPaise ?? 0));
    const status = collectedPaise === duePaise ? "BALANCED" : collectedPaise > duePaise ? "EXCESS" : "SHORT";
    rider.cash.unshift({
      id: `cash-${crypto.randomUUID()}`,
      createdAt: new Date().toISOString(),
      orderCode: rider.delivery.orderCode,
      duePaise,
      collectedPaise,
      status,
    });
    return send(res, 200, { ok: true, collectedPaise, duePaise, status });
  }

  return send(res, 404, { code: "NOT_FOUND", message: `${req.method} ${pathname} is not implemented by the demo backend.` });
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`Savour demo API listening on http://127.0.0.1:${PORT} (localhost)`);
  console.log(`Demo login: any 10-digit mobile number, OTP ${DEMO_OTP}`);
});
