"use client";
/* eslint-disable @typescript-eslint/no-explicit-any */
import { useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { ApiFail, inr, km, riderApi } from "@/lib/client-api";
import { Badge, Icon, Sheet, Spinner } from "@/components/ui";
import { haversineM } from "@/lib/geo";
import type { Fix } from "./hooks";

const MapView = dynamic(() => import("@/components/MapView"), { ssr: false, loading: () => <div className="h-[220px] animate-pulse rounded-2xl bg-line" /> });
type Toast = (t: string, tone?: "ok" | "err") => void;

/* ───────────────────────── Offer ───────────────────────── */
export function OfferScreen({ offer, fix, tileUrl, refresh, toast }: { offer: any; fix: Fix | null; tileUrl?: string; refresh: () => Promise<void>; toast: Toast }) {
  const [left, setLeft] = useState(() => Math.max(0, Math.round((new Date(offer.expiresAt).getTime() - Date.now()) / 1000)));
  const [busy, setBusy] = useState<"accept" | "reject" | null>(null);
  const total = useMemo(() => Math.max(left, 45), []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    navigator.vibrate?.([200, 100, 200]);
    const t = setInterval(() => {
      const s = Math.max(0, Math.round((new Date(offer.expiresAt).getTime() - Date.now()) / 1000));
      setLeft(s);
      if (s === 0) { clearInterval(t); void refresh(); }
    }, 500);
    return () => clearInterval(t);
  }, [offer.expiresAt, refresh]);

  async function respond(kind: "accept" | "reject") {
    setBusy(kind);
    try { await riderApi(`offers/${offer.assignmentId}/${kind}`, { method: "POST", body: kind === "reject" ? { reason: "RIDER_REJECTED" } : undefined }); if (kind === "accept") toast("Delivery confirmed"); }
    catch (e) { toast(e instanceof ApiFail ? e.message : "Failed", "err"); }
    finally { setBusy(null); await refresh(); }
  }
  const R = 34, C = 2 * Math.PI * R;
  const markers: any[] = [{ id: "r", lat: offer.restaurant.lat, lng: offer.restaurant.lng, kind: "restaurant", label: offer.restaurant.name }, ...(fix ? [{
    id: "me",
    lat: fix.lat,
    lng: fix.lng,
    kind: "rider",
    heading: fix.heading,
    speedMps: fix.speedMps,
    accuracyM: fix.accuracy,
  }] : [])];
  const circles: any[] = offer.pickupDistanceM ? [{ lat: offer.restaurant.lat, lng: offer.restaurant.lng, radiusM: offer.pickupDistanceM, color: "#c77700" }] : [];

  return (
    <div className="fixed inset-0 z-40 flex flex-col bg-canvas">
      <div className="relative">
        <MapView markers={markers} circles={circles} height="38dvh" tileUrl={tileUrl} className="!rounded-none" />
        <div className="absolute left-4 top-4 rounded-full bg-ink px-3 py-1.5 text-xs font-bold uppercase tracking-wider text-white">
          {offer.batchSize > 1 ? `Batch offer · ${offer.batchSize} orders` : "New delivery"}
        </div>
      </div>
      <div className="relative -mt-6 flex flex-1 flex-col rounded-t-3xl bg-canvas px-5 pt-5">
        <div className="flex items-start justify-between">
          <div>
            <div className="text-sm font-semibold text-ink-3">You&apos;ll earn about</div>
            <div className="num text-5xl font-extrabold tracking-tight">{offer.estCompensationPaise != null ? inr(offer.estCompensationPaise) : "—"}</div>
          </div>
          <div className="relative grid h-20 w-20 place-items-center">
            <svg width="80" height="80" className="-rotate-90"><circle cx="40" cy="40" r={R} stroke="#e7e9ee" strokeWidth="6" fill="none" /><circle cx="40" cy="40" r={R} stroke={left <= 10 ? "#d92d3a" : "#0b1220"} strokeWidth="6" fill="none" strokeLinecap="round" strokeDasharray={C} strokeDashoffset={C * (1 - Math.min(1, left / total))} style={{ transition: "stroke-dashoffset .5s linear" }} /></svg>
            <div className="num absolute text-xl font-extrabold">{left}s</div>
          </div>
        </div>
        <div className="card mt-4 divide-y divide-line">
          <div className="flex gap-3 p-4"><div className="mt-0.5 grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-brand-50 text-brand-600"><Icon name="store" size={18} /></div>
            <div><div className="font-bold">{offer.restaurant.name}</div><div className="text-sm text-ink-3">{offer.restaurant.address}</div></div></div>
          <div className="flex gap-3 p-4"><div className="mt-0.5 grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-canvas"><Icon name="pin" size={18} /></div>
            <div><div className="font-bold">Drop · {offer.dropArea}</div><div className="text-sm text-ink-3">Exact address unlocks after pickup</div></div></div>
          <div className="grid grid-cols-3 divide-x divide-line text-center">
            {[["To restaurant", km(offer.pickupDistanceM)], ["Delivery trip", km(offer.tripDistanceM)], ["Items", String(offer.itemCount)]].map(([a, b]) => <div key={a} className="p-3"><div className="num text-lg font-extrabold">{b}</div><div className="text-[12px] text-ink-3">{a}</div></div>)}
          </div>
        </div>
        {offer.batchSize > 1 && <div className="card mt-3 p-4">
          <div className="font-bold">Both orders are offered together</div>
          <div className="mt-1 text-sm text-ink-3">Same restaurant pickup · estimated added route time {offer.addedRouteMinutes} min (maximum 10 min).</div>
          <div className="mt-3 space-y-2">{offer.orders.map((order: any) => <div key={order.taskId} className="flex items-center justify-between gap-3 text-sm">
            <span className="font-semibold">{order.orderRef} · {order.dropArea}</span><span className="text-right text-ink-3">{km(order.tripDistanceM)} · {order.estCompensationPaise != null ? inr(order.estCompensationPaise) : "—"}</span>
          </div>)}</div>
          <div className="mt-2 text-xs font-semibold text-warn">Accept or decline the complete batch. Orders cannot be accepted separately.</div>
        </div>}
        {offer.paymentMode === "COD" && <div className="mt-3 flex items-center gap-2 rounded-2xl bg-warn-50 p-3 text-sm font-semibold text-warn"><Icon name="rupee" size={18} />Cash on delivery · collect {inr(offer.codAmountPaise)}</div>}
        <div className="mt-auto grid grid-cols-[1fr_2fr] gap-3 pb-6 pt-5">
          <button className="btn btn-ghost" disabled={!!busy || left === 0} onClick={() => respond("reject")}>{busy === "reject" ? <Spinner /> : "Decline"}</button>
          <button className="btn btn-go" disabled={!!busy || left === 0} onClick={() => respond("accept")}>{busy === "accept" ? <Spinner /> : left === 0 ? "Expired" : offer.batchSize > 1 ? "Accept both orders" : "Accept delivery"}</button>
        </div>
      </div>
    </div>
  );
}

/* ───────────────────────── Active delivery ───────────────────────── */
const STAGES = ["Assigned", "At restaurant", "Picked up", "On the way", "Delivered"];
const stageIndex = (s: string) => ({ ASSIGNED: 0, EN_ROUTE_PICKUP: 0, AT_RESTAURANT: 1, PICKED_UP: 2, DELIVERING: 3, DELIVERED: 4 } as Record<string, number>)[s] ?? 0;
const PRE = [["RESTAURANT_NOT_READY", "Restaurant not ready"], ["RESTAURANT_CLOSED", "Restaurant closed"], ["RESTAURANT_CANNOT_FULFIL", "Restaurant can't fulfil order"], ["RIDER_VEHICLE_ISSUE", "Vehicle problem"], ["GPS_FAILURE", "GPS / app problem"], ["EMERGENCY", "Emergency / safety"]];
const POST = [["CUSTOMER_UNREACHABLE", "Customer unreachable"], ["ADDRESS_INCORRECT", "Address incorrect"], ["DELIVERY_OTP_UNAVAILABLE", "Customer can't give OTP"], ["RIDER_VEHICLE_ISSUE", "Vehicle problem"], ["GPS_FAILURE", "GPS / app problem"], ["EMERGENCY", "Emergency / safety"]];

/** Compute an optimal multi-stop route for batch deliveries using greedy nearest-neighbor.
 * Returns { orderedDrops, lines } where lines connect rider → restaurant → drop[0] → drop[1] → ...
 * Falls back to straight-line segments when routing geometry isn't available per leg. */
function computeBatchRoute(
  rider: { lat: number; lng: number } | null,
  restaurant: { lat: number; lng: number },
  drops: { lat: number; lng: number; id: string; label: string }[],
): { orderedDrops: { lat: number; lng: number; id: string; label: string; sequence: number }[]; lines: [number, number][][] } {
  const ordered: { lat: number; lng: number; id: string; label: string; sequence: number }[] = [];
  const remaining = [...drops];
  let current = restaurant;

  // Greedy nearest-neighbor from the restaurant through all drops.
  let seq = 1;
  while (remaining.length > 0) {
    let nearestIdx = 0;
    let nearestDist = Infinity;
    for (let i = 0; i < remaining.length; i++) {
      const d = haversineM(current, remaining[i]);
      if (d < nearestDist) { nearestDist = d; nearestIdx = i; }
    }
    const chosen = remaining.splice(nearestIdx, 1)[0];
    ordered.push({ ...chosen, sequence: seq++ });
    current = chosen;
  }

  // Build line segments: rider → restaurant → drop1 → drop2 → ...
  const lines: [number, number][][] = [];
  const waypoints: [number, number][] = [];
  if (rider) waypoints.push([rider.lat, rider.lng]);
  waypoints.push([restaurant.lat, restaurant.lng]);
  for (const d of ordered) waypoints.push([d.lat, d.lng]);
  for (let i = 0; i < waypoints.length - 1; i++) {
    lines.push([waypoints[i], waypoints[i + 1]]);
  }
  return { orderedDrops: ordered, lines };
}

function SingleActiveDelivery({ task, fix, getFix, tileUrl, refresh, toast, gps, batchMarkers = [], batchLines = [], drift = null }: { task: any; fix: Fix | null; getFix: () => Promise<Fix>; tileUrl?: string; refresh: () => Promise<void>; toast: Toast; gps: string; batchMarkers?: any[]; batchLines?: [number, number][][]; drift: { reason: string; at: string } | null }) {
  const [busy, setBusy] = useState(false);
  const [code, setCode] = useState("");
  const [completeOpen, setCompleteOpen] = useState(false);
  const [problemOpen, setProblemOpen] = useState(false);
  const [otp, setOtp] = useState("");
  const [cod, setCod] = useState(false);
  const [proofKey, setProofKey] = useState<string | null>(null);
  const [formErr, setFormErr] = useState("");
  const [locIssue, setLocIssue] = useState<null | { message: string; retry: (ex: any) => Promise<void> }>(null);
  const [exCode, setExCode] = useState("GPS_UNAVAILABLE");
  const [reported, setReported] = useState<string | null>(null);
  const [routeState, setRouteState] = useState<{ key: string; route: { distanceM: number; durationSec: number; geometry: [number, number][]; steps: { instruction: string; distanceM: number; durationSec: number; lat: number; lng: number }[] } } | null>(null);
  const [routeError, setRouteError] = useState<{ key: string; message: string } | null>(null);
  const routeFix = useRef<Fix | null>(fix);
  const requestedRoute = useRef("");
  routeFix.current = fix;
  const s = task.status as string;
  const idx = stageIndex(s);
  const toRestaurant = idx <= 1;
  const target = toRestaurant ? task.restaurant : task.drop.revealed ? task.drop : null;
  const targetLat = target?.lat;
  const targetLng = target?.lng;
  const hasFix = !!fix;
  const routeKey = targetLat !== undefined && targetLng !== undefined ? `${task.id}:${targetLat},${targetLng}` : "";
  const directions = routeState?.key === routeKey ? routeState.route : null;
  const directionsError = routeError?.key === routeKey ? routeError.message : "";

  useEffect(() => {
    if (!hasFix || targetLat === undefined || targetLng === undefined) return;
    const key = routeKey;
    if (requestedRoute.current === key) return;
    const start = routeFix.current;
    if (!start) return;
    requestedRoute.current = key;
    let active = true;
    const query = new URLSearchParams({ fromLat: String(start.lat), fromLng: String(start.lng), toLat: String(targetLat), toLng: String(targetLng) });
    void riderApi<typeof directions>(`navigation/directions?${query}`, { retries: 0 })
      .then((route) => { if (active && route) setRouteState({ key, route }); })
      .catch((e) => { if (active) setRouteError({ key, message: e instanceof ApiFail ? e.message : "Route directions unavailable" }); });
    return () => { active = false; };
  }, [hasFix, targetLat, targetLng, task.id, routeKey]);

  async function locPayload() {
    try { const f = await getFix(); return { lat: f.lat, lng: f.lng, accuracy: Math.round(f.accuracy), recordedAt: f.recordedAt }; } catch { return undefined; }
  }

  async function act(path: string, extra: Record<string, unknown> = {}, exception?: any, silent = false): Promise<boolean> {
    setBusy(true);
    try {
      const location = await locPayload();
      await riderApi(`deliveries/${task.id}/${path}`, { method: "POST", body: { ...(location ? { location } : {}), ...(exception ? { exception } : {}), ...extra } });
      await refresh();
      return true;
    } catch (e) {
      if (e instanceof ApiFail && (e.code === "LOCATION_REQUIRED" || e.code === "TOO_FAR") && (e.details as any)?.exceptionAllowed) {
        setLocIssue({ message: e.message, retry: (ex) => act(path, extra, ex).then(() => undefined) });
      } else if (!silent) { setFormErr(e instanceof ApiFail ? e.message : "Failed"); toast(e instanceof ApiFail ? e.message : "Failed", "err"); }
      return false;
    } finally { setBusy(false); }
  }

  const navigate = (t: any) => { window.open(t.navUrl, "_blank", "noopener"); };
  async function callCustomer() {
    try { const c = await riderApi<any>(`deliveries/${task.id}/contact`); window.location.href = `tel:${c.phone}`; } catch (e) { toast(e instanceof ApiFail ? e.message : "Unavailable", "err"); }
  }
  async function uploadProof(file: File) {
    setBusy(true);
    try { const form = new FormData(); form.append("file", file); const r = await riderApi<any>(`deliveries/${task.id}/proof`, { method: "POST", form }); setProofKey(r.proofKey); toast("Photo attached"); }
    catch (e) { toast(e instanceof ApiFail ? e.message : "Upload failed", "err"); } finally { setBusy(false); }
  }
  async function submitComplete() {
    setFormErr("");
    const ok = await act("complete", { otp, ...(proofKey ? { proofKey } : {}), ...(task.paymentMode === "COD" ? { codCollectedPaise: cod ? task.codAmountPaise : 0 } : {}) });
    if (ok) { setCompleteOpen(false); setOtp(""); toast("Delivery complete 🎉"); }
  }
  async function report(c: string) {
    setBusy(true);
    try {
      const loc = await getFix().catch(() => null);
      if (["RESTAURANT_NOT_READY", "RESTAURANT_CLOSED", "RESTAURANT_CANNOT_FULFIL"].includes(c) && idx <= 1) {
        if (c === "RESTAURANT_NOT_READY") { await riderApi(`deliveries/${task.id}/exception`, { method: "POST", body: { code: c, location: loc ? { lat: loc.lat, lng: loc.lng } : undefined } }); toast("Reported. Operations and the restaurant were notified."); }
        else { await riderApi(`deliveries/${task.id}/cancel`, { method: "POST", body: { code: c } }); toast("Delivery released"); }
      } else if (idx <= 1 && c === "RIDER_VEHICLE_ISSUE") { await riderApi(`deliveries/${task.id}/cancel`, { method: "POST", body: { code: c } }); toast("Delivery released"); }
      else { await riderApi(`deliveries/${task.id}/exception`, { method: "POST", body: { code: c, location: loc ? { lat: loc.lat, lng: loc.lng } : undefined } }); setReported(c); toast("Reported to operations"); }
      setProblemOpen(false); await refresh();
    } catch (e) { toast(e instanceof ApiFail ? e.message : "Failed", "err"); } finally { setBusy(false); }
  }

  const riderStaleSeconds = fix ? Math.max(0, Math.round((Date.now() - new Date(fix.recordedAt).getTime()) / 1000)) : null;
  const markers: any[] = batchMarkers.length > 0
    ? [
        { id: "p", lat: task.restaurant.lat, lng: task.restaurant.lng, kind: "restaurant", label: task.restaurant.name },
        ...batchMarkers,
        ...(fix ? [{
          id: "me",
          lat: fix.lat,
          lng: fix.lng,
          kind: "rider",
          heading: fix.heading,
          speedMps: fix.speedMps,
          accuracyM: fix.accuracy,
          staleSeconds: riderStaleSeconds,
        }] : []),
      ]
    : [
        { id: "p", lat: task.restaurant.lat, lng: task.restaurant.lng, kind: "restaurant", label: task.restaurant.name },
        ...(task.drop.revealed ? [{ id: "d", lat: task.drop.lat, lng: task.drop.lng, kind: "customer", label: "Customer" }] : []),
        ...(fix ? [{
          id: "me",
          lat: fix.lat,
          lng: fix.lng,
          kind: "rider",
          heading: fix.heading,
          speedMps: fix.speedMps,
          accuracyM: fix.accuracy,
          staleSeconds: riderStaleSeconds,
        }] : []),
      ];
  const lines: [number, number][][] = batchLines.length > 0
    ? batchLines
    : directions?.geometry?.length ? [directions.geometry] : fix && target ? [[[fix.lat, fix.lng], [target.lat, target.lng]]] : [];
  const nextStep = directions?.steps.find((step) => {
    if (!fix) return true;
    const dy = (step.lat - fix.lat) * 111_000;
    const dx = (step.lng - fix.lng) * 111_000 * Math.cos((fix.lat * Math.PI) / 180);
    return Math.hypot(dx, dy) > 40;
  });
  const highlightLines: [number, number][][] = fix && nextStep ? [[[fix.lat, fix.lng], [nextStep.lat, nextStep.lng]]] : fix && target ? [[[fix.lat, fix.lng], [target.lat, target.lng]]] : [];

  const cta = {
    ASSIGNED: { label: "Start navigation to restaurant", run: async () => { await act("start-pickup", {}, undefined, true); navigate(task.restaurant); } },
    EN_ROUTE_PICKUP: { label: "I've arrived at the restaurant", run: () => act("arrive") },
    AT_RESTAURANT: { label: "Confirm pickup", run: () => act("pickup", { orderCode: code }) },
    PICKED_UP: { label: "Start delivery", run: async () => { await act("start-delivery"); } },
    DELIVERING: { label: "Complete delivery", run: async () => setCompleteOpen(true) },
  }[s] as { label: string; run: () => Promise<unknown> | void } | undefined;

  return (
    <div className="space-y-4 pb-4">
      <div className="card p-4">
        <div className="mb-3 flex items-center justify-between"><Badge tone="dark">{task.orderRef}</Badge><span className="text-sm font-semibold text-ink-3">{task.itemCount} item{task.itemCount > 1 ? "s" : ""} · {inr(task.estCompensationPaise ?? 0)}</span></div>
        <div className="flex items-center">
          {STAGES.map((l, i) => (
            <div key={l} className="flex flex-1 items-center last:flex-none">
              <div className={`grid h-7 w-7 shrink-0 place-items-center rounded-full text-[11px] font-bold ${i < idx ? "bg-go text-white" : i === idx ? "bg-ink text-white" : "bg-line text-ink-3"}`}>{i < idx ? <Icon name="check" size={14} stroke={3} /> : i + 1}</div>
              {i < STAGES.length - 1 && <div className={`mx-1 h-0.5 flex-1 ${i < idx ? "bg-go" : "bg-line"}`} />}
            </div>
          ))}
        </div>
        <div className="mt-2 text-[15px] font-bold">{STAGES[idx]}</div>
      </div>

      <MapView markers={markers} lines={lines} highlightLines={highlightLines} height={230} tileUrl={tileUrl} />
      {directions ? <div className="card flex items-center gap-3 p-4"><div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-brand-50 text-brand-600"><Icon name="nav" /></div><div className="min-w-0 flex-1"><div className="text-sm font-bold">{nextStep?.instruction ?? "You are at the destination"}</div><div className="text-xs text-ink-3">{nextStep ? `${km(nextStep.distanceM)} to next maneuver` : "Route complete"} · {km(directions.distanceM)} total · about {Math.ceil(directions.durationSec / 60)} min</div></div></div> : directionsError && <div className="rounded-2xl bg-warn-50 p-3 text-sm text-warn">{directionsError} — use the external map link below.</div>}
      {gps !== "ok" && <div className="flex items-center gap-2 rounded-2xl bg-warn-50 p-3 text-sm font-medium text-warn"><Icon name="gps" size={18} />{gps === "denied" ? "Location is blocked — enable it to navigate and confirm steps." : "Waiting for GPS signal…"}</div>}
      {fix && fix.accuracy != null && fix.accuracy > 90 && <div className="flex items-center gap-2 rounded-2xl bg-warn-50 p-3 text-sm font-medium text-warn"><Icon name="alert" size={18} />GPS accuracy low (±{Math.round(fix.accuracy)} m) — position may be imprecise</div>}
      {fix && fix.heading == null && <div className="flex items-center gap-2 rounded-2xl bg-warn-50 p-3 text-sm font-medium text-warn"><Icon name="alert" size={18} />Compass unavailable — heading direction not shown</div>}
      {drift && <div className="flex items-center gap-2 rounded-2xl bg-bad-50 p-3 text-sm font-medium text-bad"><Icon name="alert" size={18} />{drift.reason}</div>}
      {fix && riderStaleSeconds != null && riderStaleSeconds > 90 && <div className="flex items-center gap-2 rounded-2xl bg-warn-50 p-3 text-sm font-medium text-warn"><Icon name="clock" size={18} />Location fix is {riderStaleSeconds}s old — may not reflect current position</div>}

      <div className="card divide-y divide-line">
        {toRestaurant ? (
          <div className="p-4">
            <div className="flex items-start gap-3"><div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-brand-50 text-brand-600"><Icon name="store" /></div>
              <div className="min-w-0 flex-1"><div className="text-lg font-bold">{task.restaurant.name}</div><div className="text-sm text-ink-2">{task.restaurant.address}</div>{task.restaurant.notes && <div className="mt-1 text-sm text-ink-3">Note: {task.restaurant.notes}</div>}</div>
              <button className="btn btn-ghost btn-sm" onClick={() => navigate(task.restaurant)}><Icon name="nav" size={16} />Map</button></div>
            <div className="mt-3 flex items-center gap-2">{task.readyConfirmed ? <Badge tone="go" dot>Food is ready</Badge> : <Badge tone="warn" dot>Being prepared</Badge>}<span className="text-sm text-ink-3">Drop area: {task.drop.area}</span></div>
          </div>
        ) : task.drop.revealed ? (
          <div className="p-4">
            <div className="flex items-start gap-3"><div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-ink text-white"><Icon name="pin" /></div>
              <div className="min-w-0 flex-1"><div className="text-lg font-bold">{task.drop.customerName}</div><div className="text-sm text-ink-2">{task.drop.address}</div>{task.drop.instructions && <div className="mt-2 rounded-xl bg-canvas p-2.5 text-sm">“{task.drop.instructions}”</div>}</div></div>
            <div className="mt-3 grid grid-cols-2 gap-2"><button className="btn btn-ghost btn-sm" onClick={() => navigate(task.drop)}><Icon name="nav" size={16} />Navigate</button><button className="btn btn-ghost btn-sm" onClick={callCustomer}><Icon name="phone" size={16} />Call customer</button></div>
          </div>
        ) : null}
        {task.paymentMode === "COD" && <div className="flex items-center gap-2 p-4 text-sm font-semibold text-warn"><Icon name="rupee" size={18} />Collect {inr(task.codAmountPaise)} cash from the customer</div>}
        {s === "AT_RESTAURANT" && (
          <div className="p-4">
            <label className="label">Order code · last 4 characters of <b>{task.orderRef}</b></label>
            <input className="input num text-center text-2xl font-bold uppercase tracking-[0.4em]" maxLength={4} value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} placeholder="••••" />
            <p className="mt-2 text-[12px] text-ink-3">Match it with the label on the bag. Pickup unlocks the customer&apos;s address.</p>
          </div>
        )}
        {reported && <div className="p-4 text-sm"><Badge tone="warn" dot>Reported: {reported.replace(/_/g, " ").toLowerCase()}</Badge><div className="mt-1 text-ink-3">Operations has been alerted and will help.</div></div>}
      </div>

      {formErr && s !== "DELIVERING" && <div className="rounded-2xl bg-bad-50 p-3 text-sm font-medium text-bad">{formErr}</div>}
      <div className="sticky bottom-24 space-y-2">
        {cta && <button className="btn btn-brand w-full shadow-[var(--shadow-float)]" disabled={busy || (s === "AT_RESTAURANT" && code.length < 4)} onClick={() => cta.run()}>{busy ? <Spinner /> : cta.label}</button>}
        <button className="btn btn-ghost w-full" onClick={() => setProblemOpen(true)}><Icon name="alert" size={18} />Having a problem?</button>
      </div>

      <Sheet open={completeOpen} onClose={() => setCompleteOpen(false)} title="Complete delivery" tall>
        <p className="mb-3 text-sm text-ink-2">Ask the customer for the 6-digit delivery code shown in their Savour app.</p>
        <input className="input num text-center text-4xl font-extrabold tracking-[0.35em]" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={otp} onChange={(e) => setOtp(e.target.value.replace(/\D/g, ""))} placeholder="······" style={{ minHeight: 72 }} />
        {task.paymentMode === "COD" && <label className="mt-4 flex items-center gap-3 rounded-2xl bg-warn-50 p-4 font-semibold text-warn"><input type="checkbox" className="h-5 w-5" checked={cod} onChange={(e) => setCod(e.target.checked)} />I collected exactly {inr(task.codAmountPaise)}</label>}
        <label className="mt-3 flex cursor-pointer items-center gap-3 rounded-2xl border border-dashed border-line p-4"><Icon name="camera" /><span className="flex-1 text-sm font-medium">{proofKey ? "Proof photo attached ✓" : "Add proof photo (optional)"}</span><input type="file" accept="image/*" capture="environment" className="hidden" onChange={(e) => e.target.files?.[0] && uploadProof(e.target.files[0])} /></label>
        {formErr && <div className="mt-3 rounded-2xl bg-bad-50 p-3 text-sm font-medium text-bad">{formErr}</div>}
        <button className="btn btn-go mt-4 w-full" disabled={busy || otp.length !== 6 || (task.paymentMode === "COD" && !cod)} onClick={submitComplete}>{busy ? <Spinner /> : "Confirm delivery"}</button>
        <button className="btn btn-ghost mt-2 w-full" onClick={() => { setCompleteOpen(false); setProblemOpen(true); }}>Customer can&apos;t give the code</button>
      </Sheet>

      <Sheet open={problemOpen} onClose={() => setProblemOpen(false)} title="What's wrong?">
        <div className="space-y-2">
          {(idx <= 1 ? PRE : POST).map(([c, l]) => (
            <button key={c} disabled={busy} onClick={() => report(c)} className={`flex w-full items-center justify-between rounded-2xl border p-4 text-left font-semibold ${c === "EMERGENCY" ? "border-bad/30 bg-bad-50 text-bad" : "border-line bg-white"}`}>{l}<Icon name="chevron" size={18} /></button>
          ))}
          {s === "DELIVERING" && reported && ["CUSTOMER_UNREACHABLE", "ADDRESS_INCORRECT"].includes(reported) && (
            <button className="btn btn-danger mt-2 w-full" disabled={busy} onClick={async () => { const ok = await act("fail", { code: reported }); if (ok) { setProblemOpen(false); toast("Delivery marked failed. Operations will coordinate next steps."); } }}>Mark delivery failed</button>
          )}
        </div>
        <p className="mt-4 text-[12px] text-ink-3">{idx <= 1 ? "Restaurant issues release the order to another rider. " : "After pickup, issues go straight to operations. "}Customer-unreachable requires a short wait at the drop point before failing a delivery.</p>
      </Sheet>

      <Sheet open={!!locIssue} onClose={() => setLocIssue(null)} title="Location check">
        <p className="text-[15px] text-ink-2">{locIssue?.message}</p>
        <div className="mt-4 space-y-2">
          {[["GPS_UNAVAILABLE", "My GPS isn't working"], ["GPS_INACCURATE", "GPS is inaccurate here"], ["ADDRESS_PIN_INCORRECT", "The map pin is wrong"]].map(([c, l]) => (
            <label key={c} className={`flex items-center gap-3 rounded-2xl border-2 p-4 font-semibold ${exCode === c ? "border-ink" : "border-line"}`}><input type="radio" checked={exCode === c} onChange={() => setExCode(c)} className="accent-black" />{l}</label>
          ))}
        </div>
        <p className="mt-3 text-[12px] text-ink-3">This is recorded and reviewed by operations. Misuse can lead to account action.</p>
        <button className="btn btn-primary mt-4 w-full" disabled={busy} onClick={async () => { const l = locIssue; setLocIssue(null); await l?.retry({ code: exCode }); }}>Report &amp; continue</button>
      </Sheet>
    </div>
  );
}

export function ActiveDelivery(props: { task: any; fix: Fix | null; getFix: () => Promise<Fix>; tileUrl?: string; refresh: () => Promise<void>; toast: Toast; gps: string; drift: { reason: string; at: string } | null }) {
  const tasks: any[] = props.task.batchTasks?.length ? props.task.batchTasks : [props.task];
  const [selectedId, setSelectedId] = useState(props.task.id);
  const selected = tasks.find((item) => item.id === selectedId) ?? tasks[0];

  // Batch route visualization: rider → restaurant → drop1 → drop2 → ...
  let batchMarkers: any[] = [];
  let batchLines: [number, number][][] = [];
  if (tasks.length > 1 && props.fix && tasks[0].restaurant) {
    const restaurant = tasks[0];
    const drops = tasks.map((t, i) => ({
      lat: t.drop.lat,
      lng: t.drop.lng,
      id: `drop-${i}`,
      label: t.drop.customerName || `Drop ${i + 1}`,
    }));
    const { orderedDrops, lines } = computeBatchRoute(
      { lat: props.fix.lat, lng: props.fix.lng },
      { lat: restaurant.restaurant.lat, lng: restaurant.restaurant.lng },
      drops,
    );
    batchMarkers = orderedDrops.map((d) => ({
      id: d.id,
      lat: d.lat,
      lng: d.lng,
      kind: "customer" as const,
      label: d.label,
      sequence: d.sequence,
    }));
    batchLines = lines;
  }

  return <div className="space-y-3">
    {tasks.length > 1 && <div className="card space-y-2 p-3">
      <div className="text-sm font-bold">Batch · {tasks.length} orders · complete each separately</div>
      {tasks.map((item) => <button key={item.id} className={`flex w-full items-center justify-between rounded-xl p-3 text-left ${item.id === selected.id ? "bg-brand-50" : "bg-canvas"}`} onClick={() => setSelectedId(item.id)}>
        <span><b>{item.orderRef}</b><span className="ml-2 text-xs text-ink-3">Drop · {item.drop.area}</span></span>
        <Badge>{item.status.replace(/_/g, " ")}</Badge>
      </button>)}
    </div>}
    <SingleActiveDelivery key={selected.id} {...props} task={selected} batchMarkers={batchMarkers} batchLines={batchLines} drift={props.drift} />
  </div>;
}
