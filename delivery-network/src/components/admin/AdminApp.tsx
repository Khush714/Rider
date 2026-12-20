"use client";
/* eslint-disable @typescript-eslint/no-explicit-any */
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import dynamic from "next/dynamic";
import { ApiFail, adminApi, ago, clock, human, inr, km } from "@/lib/client-api";
import { Badge, Empty, Field, Icon, Logo, Sheet, Spinner, statusTone, useToast } from "@/components/ui";

const MapView = dynamic(() => import("@/components/MapView"), { ssr: false, loading: () => <div className="h-full min-h-[300px] animate-pulse rounded-2xl bg-line" /> });
type Toast = (t: string, tone?: "ok" | "err") => void;

function useApi<T = any>(path: string | null, every = 0) {
  const [data, setData] = useState<T | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const load = useCallback(async () => {
    if (!path) return;
    try { setData(await adminApi<T>(path)); setErr(null); } catch (e) { setErr(e instanceof ApiFail ? e.message : "Failed"); } finally { setLoading(false); }
  }, [path]);
  useEffect(() => { setLoading(true); void load(); if (!every) return; const t = setInterval(() => document.visibilityState === "visible" && void load(), every); return () => clearInterval(t); }, [load, every]);
  return { data, err, loading, reload: load };
}

type PField = { key: string; label: string; type?: "text" | "number" | "datetime-local" | "textarea" | "select"; options?: string[]; initial?: string };
function usePrompt() {
  const [st, setSt] = useState<null | { title: string; fields: PField[]; resolve: (v: Record<string, string> | null) => void; confirm?: string; danger?: boolean }>(null);
  const [vals, setVals] = useState<Record<string, string>>({});
  const ask = (title: string, fields: PField[], o: { confirm?: string; danger?: boolean } = {}) => new Promise<Record<string, string> | null>((resolve) => { setVals(Object.fromEntries(fields.map((f) => [f.key, f.initial ?? ""]))); setSt({ title, fields, resolve, ...o }); });
  const done = (v: Record<string, string> | null) => { st?.resolve(v); setSt(null); };
  const node = (
    <Sheet open={!!st} onClose={() => done(null)} title={st?.title}>
      <div className="space-y-3">
        {st?.fields.map((f) => (
          <Field key={f.key} label={f.label}>
            {f.type === "textarea" ? <textarea className="input py-3" rows={3} value={vals[f.key] ?? ""} onChange={(e) => setVals({ ...vals, [f.key]: e.target.value })} />
              : f.type === "select" ? <select className="input" value={vals[f.key] ?? ""} onChange={(e) => setVals({ ...vals, [f.key]: e.target.value })}>{f.options?.map((o) => <option key={o} value={o}>{o}</option>)}</select>
              : <input className="input" type={f.type ?? "text"} value={vals[f.key] ?? ""} onChange={(e) => setVals({ ...vals, [f.key]: e.target.value })} />}
          </Field>
        ))}
        <button className={`btn w-full ${st?.danger ? "btn-danger" : "btn-primary"}`} onClick={() => done(vals)}>{st?.confirm ?? "Confirm"}</button>
      </div>
    </Sheet>
  );
  return { ask, node };
}

async function run(toast: Toast, fn: () => Promise<unknown>, ok = "Done", after?: () => void) {
  try { await fn(); toast(ok); after?.(); } catch (e) { toast(e instanceof ApiFail ? `${e.message}${(e.details as any)?.reasons ? ` (${(e.details as any).reasons.join(", ")})` : (e.details as any)?.missing ? ` — missing: ${(e.details as any).missing.join(", ")}` : ""}` : "Failed", "err"); }
}

const Stat = ({ label, value, tone, sub }: { label: string; value: ReactNode; tone?: string; sub?: string }) => (
  <div className="card p-4"><div className="text-[12px] font-semibold uppercase tracking-wide text-ink-3">{label}</div><div className={`num mt-1.5 text-3xl font-extrabold tracking-tight ${tone ?? ""}`}>{value}</div>{sub && <div className="mt-0.5 text-[12px] text-ink-3">{sub}</div>}</div>
);
const Th = ({ children }: { children?: ReactNode }) => <th className="whitespace-nowrap px-4 py-3 text-left text-[12px] font-semibold uppercase tracking-wide text-ink-3">{children}</th>;
const Td = ({ children, className = "" }: { children?: ReactNode; className?: string }) => <td className={`px-4 py-3 text-[14px] ${className}`}>{children}</td>;

/* ───────────────────────── Login ───────────────────────── */
function Login({ onDone }: { onDone: (me: any) => void }) {
  const [email, setEmail] = useState(""); const [pw, setPw] = useState(""); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  async function go(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setErr("");
    try { onDone(await adminApi("auth/login", { method: "POST", body: { email, password: pw } })); } catch (x) { setErr(x instanceof ApiFail ? x.message : "Failed"); } finally { setBusy(false); }
  }
  return (
    <div className="grid min-h-dvh place-items-center bg-ink px-5">
      <form onSubmit={go} className="w-full max-w-sm rounded-3xl bg-white p-8 shadow-[var(--shadow-float)]">
        <Logo /><h1 className="mt-8 text-2xl font-extrabold tracking-tight">Operations console</h1><p className="mt-1 text-sm text-ink-3">Authorised Savour staff only. Activity is audited.</p>
        <div className="mt-6 space-y-3"><input className="input" type="email" placeholder="Email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" /><input className="input" type="password" placeholder="Password" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="current-password" /></div>
        {err && <div className="mt-3 rounded-2xl bg-bad-50 p-3 text-sm font-medium text-bad">{err}</div>}
        <button className="btn btn-brand mt-5 w-full" disabled={busy || !email || !pw}>{busy ? <Spinner /> : "Sign in"}</button>
      </form>
    </div>
  );
}

/* ───────────────────────── Overview ───────────────────────── */
function Overview({ perms, openTask, toast }: { perms: string[]; openTask: (id: string) => void; toast: Toast }) {
  const d = useApi("dashboard", 8000);
  const map = useApi(perms.includes("*") || perms.includes("map.view") ? "map" : null, 6000);
  const inc = useApi("incidents?status=OPEN", 10000);
  const list = useApi("deliveries?status=ACTIVE&limit=8", 8000);
  if (!d.data) return <div className="grid place-items-center py-24"><Spinner size={28} /></div>;
  const k = d.data.kpis, pf = d.data.performance;
  const markers: any[] = [
    ...(map.data?.riders ?? []).map((r: any) => ({ id: r.id, lat: r.lat, lng: r.lng, kind: r.stale ? "rider-stale" : "rider", label: `${r.name ?? "Rider"} · ${human(r.status)}` })),
    ...(map.data?.deliveries ?? []).flatMap((t: any) => [{ id: `${t.id}p`, lat: t.restaurant.lat, lng: t.restaurant.lng, kind: "restaurant", label: `${t.orderRef} · ${t.restaurant.name} · ${human(t.status)}` }, { id: `${t.id}d`, lat: t.drop.lat, lng: t.drop.lng, kind: "customer", label: `Drop · ${t.orderRef}` }]),
  ];
  const maxH = Math.max(1, ...d.data.ordersByHour.map((h: any) => h.n));
  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Active deliveries" value={k.activeDeliveries} />
        <Stat label="Unassigned" value={k.unassigned} tone={k.unassigned ? "text-warn" : ""} sub={`${k.assignmentFailures} dispatch failures`} />
        <Stat label="Delayed (SLA)" value={k.delayed} tone={k.delayed ? "text-bad" : ""} sub={`> ${pf.slaMinutes} min`} />
        <Stat label="Completed · 24h" value={k.completed24h} tone="text-go" sub={`${k.cancelled24h} cancelled/failed`} />
        <Stat label="Riders online" value={k.ridersOnline} />
        <Stat label="Available" value={k.ridersAvailable} tone="text-go" />
        <Stat label="On delivery" value={k.ridersOnDelivery} />
        <Stat label="On-time rate" value={`${Math.round(pf.onTimeRate * 100)}%`} sub={`avg ${pf.avgDeliveryMinutes} min · pickup wait ${pf.avgPickupWaitMinutes}m`} />
      </div>
      <div className="grid gap-6 xl:grid-cols-[1.6fr_1fr]">
        <div className="card overflow-hidden">
          <div className="flex items-center justify-between border-b border-line p-4"><div className="font-bold">Live map</div><div className="flex gap-3 text-[12px] font-semibold text-ink-3"><span><i className="mr-1 inline-block h-2.5 w-2.5 rounded-full bg-go" />Rider</span><span><i className="mr-1 inline-block h-2.5 w-2.5 rounded-full bg-brand" />Restaurant</span><span><i className="mr-1 inline-block h-2.5 w-2.5 rounded-full bg-ink" />Drop</span></div></div>
          {map.data ? <MapView markers={markers} height={420} className="!rounded-none" /> : <div className="p-10"><Empty icon="lock" title="Map restricted" body="Your role does not include live rider locations." /></div>}
        </div>
        <div className="space-y-6">
          <div className="card"><div className="border-b border-line p-4 font-bold">Open incidents</div>
            <div className="divide-y divide-line">{(inc.data ?? []).slice(0, 6).map((i: any) => <div key={i.id} className="flex items-center justify-between gap-3 p-3.5"><div className="min-w-0"><div className="truncate text-sm font-semibold">{human(i.kind)} {i.orderRef && <span className="text-ink-3">· {i.orderRef}</span>}</div><div className="truncate text-[12px] text-ink-3">{i.reason ?? ""} · {ago(i.createdAt)}</div></div><Badge tone={statusTone(i.severity)}>{i.severity}</Badge></div>)}
              {inc.data?.length === 0 && <Empty icon="shield" title="All clear" body="No open incidents." />}</div></div>
          <div className="card p-4"><div className="mb-3 font-bold">Orders · last 12h</div><div className="flex h-24 items-end gap-1.5">{d.data.ordersByHour.map((h: any) => <div key={h.h} className="flex flex-1 flex-col items-center gap-1"><div className="w-full rounded-md bg-ink" style={{ height: `${Math.max(6, (h.n / maxH) * 88)}px` }} title={`${h.n}`} /><span className="text-[10px] text-ink-3">{h.h.slice(0, 2)}</span></div>)}{d.data.ordersByHour.length === 0 && <div className="m-auto text-sm text-ink-3">No orders yet</div>}</div></div>
        </div>
      </div>
      <div className="grid gap-6 lg:grid-cols-2">
        <div className="card overflow-hidden"><div className="flex items-center justify-between border-b border-line p-4 font-bold">Active deliveries</div>
          <table className="w-full"><tbody className="divide-y divide-line">{(list.data?.items ?? []).map((t: any) => <tr key={t.id} className="cursor-pointer hover:bg-canvas" onClick={() => openTask(t.id)}><Td><b>{t.orderRef}</b><div className="text-[12px] text-ink-3">{t.restaurantName}</div></Td><Td><Badge tone={statusTone(t.status)}>{human(t.status)}</Badge>{t.delayed && <Badge tone="bad">Late</Badge>}</Td><Td className="text-ink-3">{t.riderName ?? "—"}</Td></tr>)}</tbody></table>
          {list.data?.items.length === 0 && <Empty icon="bag" title="No active deliveries" />}</div>
        <div className="card overflow-hidden"><div className="border-b border-line p-4 font-bold">Rider performance · 7 days</div>
          <table className="w-full"><tbody className="divide-y divide-line">{d.data.riderLeaders.map((r: any) => <tr key={r.id}><Td><b>{r.name ?? "—"}</b></Td><Td className="num">{r.delivered} deliveries</Td><Td className="num text-ink-3">{r.avgMinutes ? `${r.avgMinutes} min` : "—"}</Td><Td className="num">{Math.round((r.acceptance ?? 0) * 100)}% accept</Td></tr>)}</tbody></table>
          {d.data.riderLeaders.length === 0 && <Empty icon="users" title="No approved riders yet" />}</div>
      </div>
      <p className="text-[12px] text-ink-3">Offers 24h: {pf.offers24h} · expired {pf.offersExpired24h} · declined {pf.offersRejected24h}. {void toast}</p>
    </div>
  );
}

/* ───────────────────────── Deliveries ───────────────────────── */
function DispatchInsights() {
  const efficiency = useApi("analytics/delivery-efficiency", 30000);
  const forecast = useApi("analytics/demand-forecast", 60000);
  const positioning = useApi("analytics/rider-positioning", 30000);
  return <div className="space-y-6">
    <section>
      <h2 className="mb-3 text-xl font-extrabold">Delivery efficiency · last 7 days</h2>
      {efficiency.data && <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Delivered" value={efficiency.data.delivered} />
        <Stat label="On-time rate" value={efficiency.data.onTimeRate === null ? "—" : `${Math.round(efficiency.data.onTimeRate * 100)}%`} sub={`SLA ${efficiency.data.slaMinutes} min`} />
        <Stat label="Average delivery" value={`${efficiency.data.averageDeliveryMinutes} min`} />
        <Stat label="Batched deliveries" value={efficiency.data.delivered ? `${efficiency.data.batchedDeliveries} (${Math.round(efficiency.data.batchShare * 100)}%)` : "—"} />
      </div>}
      <p className="mt-2 text-xs text-ink-3">{efficiency.data?.privacy ?? "Aggregate metrics only; no rider identities or individual location history."}</p>
    </section>
    <section className="space-y-3">
      <div><h2 className="text-xl font-extrabold">Demand forecast</h2><p className="text-sm text-ink-3">Historical counts for this IST weekday/hour, up to 28 days. Forecasts are withheld until at least 3 matching observations exist.</p></div>
      <div className="card divide-y divide-line">{(forecast.data?.areas ?? []).map((area: any) => <div key={area.serviceAreaId} className="flex flex-wrap items-center justify-between gap-3 p-4">
        <div><b>{area.area}</b><div className="text-xs text-ink-3">{area.sampleDays} matching day(s) sampled</div></div>
        <div className="flex items-center gap-3"><span className="num font-bold">{area.forecastOrders === null ? "Insufficient data" : `~${area.forecastOrders} orders`}</span><Badge tone={area.confidence === "HIGH" ? "go" : area.confidence === "INSUFFICIENT_DATA" ? "warn" : "neutral"}>{human(area.confidence)}</Badge></div>
      </div>)}{forecast.data?.areas?.length === 0 && <div className="p-4 text-sm text-ink-3">No active service areas.</div>}</div>
    </section>
    <section className="space-y-3">
      <div><h2 className="text-xl font-extrabold">Rider positioning suggestions</h2><p className="text-sm text-ink-3">Advisory only. Based on aggregated recent orders and available-rider counts by service area, not individual location history. No rider is moved automatically.</p></div>
      <div className="card divide-y divide-line">{(positioning.data?.areas ?? []).map((area: any) => <div key={area.serviceAreaId} className="flex flex-wrap items-center justify-between gap-3 p-4">
        <div><b>{area.area}</b><div className="text-xs text-ink-3">{area.recentOrders} orders / 3h · {area.availableRiders} available riders</div></div>
        <Badge tone={area.recommendation === "CONSIDER_STAGING" ? "warn" : "neutral"}>{area.recommendation === "CONSIDER_STAGING" ? "Consider voluntary staging" : "No staging suggestion"}</Badge>
      </div>)}{positioning.data?.areas?.length === 0 && <div className="p-4 text-sm text-ink-3">No active service areas.</div>}</div>
      <p className="text-[11px] text-ink-3">{positioning.data?.note}</p>
    </section>
  </div>;
}

function Deliveries({ openTask, toast, canManage }: { openTask: (id: string) => void; toast: Toast; canManage: boolean }) {
  const [status, setStatus] = useState("ACTIVE"); const [q, setQ] = useState(""); const [page, setPage] = useState(1);
  const { data, reload } = useApi(`deliveries?status=${status}&q=${encodeURIComponent(q)}&page=${page}&limit=20`, 10000);
  const prompt = usePrompt();
  async function intake() {
    const v = await prompt.ask("Manual delivery intake", [
      { key: "marketplaceOrderId", label: "Marketplace order ID" }, { key: "orderRef", label: "Order reference (e.g. SVR-10234)" }, { key: "restaurantId", label: "Restaurant ID" }, { key: "restaurantName", label: "Restaurant name" },
      { key: "rAddress", label: "Restaurant address" }, { key: "rLat", label: "Restaurant latitude", type: "number" }, { key: "rLng", label: "Restaurant longitude", type: "number" },
      { key: "dAddress", label: "Drop address" }, { key: "dArea", label: "Drop area / locality" }, { key: "dLat", label: "Drop latitude", type: "number" }, { key: "dLng", label: "Drop longitude", type: "number" },
      { key: "cName", label: "Customer name" }, { key: "cPhone", label: "Customer phone" }, { key: "prep", label: "Preparation minutes", type: "number", initial: "15" }, { key: "mode", label: "Payment", type: "select", options: ["PREPAID", "COD"] }, { key: "cod", label: "COD amount (paise)", type: "number", initial: "0" },
    ], { confirm: "Create delivery" });
    if (!v) return;
    await run(toast, () => adminApi("deliveries/intake", { method: "POST", body: {
      eventId: `manual-${Date.now()}`, version: 1, marketplaceOrderId: v.marketplaceOrderId, orderRef: v.orderRef,
      restaurant: { id: v.restaurantId, name: v.restaurantName, address: v.rAddress, lat: Number(v.rLat), lng: Number(v.rLng) },
      dropoff: { address: v.dAddress, area: v.dArea, lat: Number(v.dLat), lng: Number(v.dLng), customerName: v.cName, customerPhone: v.cPhone },
      preparationMinutes: Number(v.prep), payment: { mode: v.mode, codAmountPaise: Number(v.cod) }, itemCount: 1,
    } }), "Delivery created and dispatching", reload);
  }
  return (
    <div className="space-y-4">{prompt.node}
      <div className="flex flex-wrap items-center gap-3">
        <select className="input !min-h-[44px] !w-auto" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>{["ACTIVE", "", "SEARCHING", "OFFERED", "ASSIGNED", "AT_RESTAURANT", "DELIVERING", "UNASSIGNABLE", "DELIVERED", "CANCELLED", "FAILED"].map((s) => <option key={s} value={s}>{s ? human(s) : "All statuses"}</option>)}</select>
        <input className="input !min-h-[44px] !w-64" placeholder="Search order, restaurant…" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} />
        <div className="flex-1" />{canManage && <button className="btn btn-primary btn-sm" onClick={intake}><Icon name="plus" size={16} />Manual intake</button>}
      </div>
      <div className="card overflow-x-auto"><table className="w-full min-w-[720px]"><thead className="border-b border-line bg-canvas/60"><tr><Th>Order</Th><Th>Restaurant</Th><Th>Status</Th><Th>Rider</Th><Th>Distance</Th><Th>Created</Th></tr></thead>
        <tbody className="divide-y divide-line">{(data?.items ?? []).map((t: any) => <tr key={t.id} onClick={() => openTask(t.id)} className="cursor-pointer hover:bg-canvas"><Td><b>{t.orderRef}</b><div className="text-[12px] text-ink-3">{t.paymentMode}</div></Td><Td>{t.restaurantName}<div className="text-[12px] text-ink-3">→ {t.dropArea}</div></Td><Td><Badge tone={statusTone(t.status)} dot>{human(t.status)}</Badge>{t.delayed && <span className="ml-1"><Badge tone="bad">Late</Badge></span>}</Td><Td>{t.riderName ?? <span className="text-ink-3">—</span>}</Td><Td className="num">{km(t.distanceM)}</Td><Td className="text-ink-3">{ago(t.createdAt)}</Td></tr>)}</tbody></table>
        {data?.items.length === 0 && <Empty title="No deliveries" body="Deliveries appear here when the Marketplace requests Savour delivery." />}</div>
      <div className="flex items-center justify-between text-sm text-ink-3"><span>{data?.total ?? 0} total</span><div className="flex gap-2"><button className="btn btn-ghost btn-sm" disabled={page === 1} onClick={() => setPage(page - 1)}>Prev</button><button className="btn btn-ghost btn-sm" disabled={(data?.total ?? 0) <= page * 20} onClick={() => setPage(page + 1)}>Next</button></div></div>
    </div>
  );
}

function TaskSheet({ id, onClose, toast, canManage, canSeeAudit }: { id: string | null; onClose: () => void; toast: Toast; canManage: boolean; canSeeAudit: boolean }) {
  const { data, reload } = useApi(id ? `deliveries/${id}` : null, 6000);
  const prompt = usePrompt();
  const [dispatchOpen, setDispatchOpen] = useState<any>(null);
  const t = data?.task;
  const terminal = t && ["DELIVERED", "CANCELLED", "FAILED"].includes(t.status);
  async function openDispatch() { try { setDispatchOpen(await adminApi(`deliveries/${id}/eligible-riders`)); } catch (e) { toast(e instanceof ApiFail ? e.message : "Failed", "err"); } }
  async function assign(riderId: string) {
    const v = await prompt.ask("Reason for manual dispatch", [{ key: "reason", label: "Reason", type: "textarea" }]);
    if (v) await run(toast, () => adminApi(`deliveries/${id}/assign`, { method: "POST", body: { riderId, reason: v.reason } }), "Offer sent to rider", () => { setDispatchOpen(null); void reload(); });
  }
  return (
    <Sheet open={!!id} onClose={onClose} title={t ? `${t.orderRef} · ${t.restaurantName}` : "Delivery"} tall>{prompt.node}
      {!t ? <div className="grid place-items-center py-16"><Spinner size={28} /></div> : (<div className="space-y-5">
        <div className="flex flex-wrap items-center gap-2"><Badge tone={statusTone(t.status)} dot>{human(t.status)}</Badge><Badge>{t.paymentMode}</Badge><Badge>{km(t.distanceM)}</Badge>{t.completionMethod === "ADMIN_EXCEPTION" && <Badge tone="warn">Admin exception</Badge>}</div>
        {data.batchTasks?.length > 1 && <div className="rounded-2xl bg-brand-50 p-4">
          <div className="font-bold">Batch assignment · {data.batchTasks.length} orders</div>
          <div className="mt-2 space-y-1 text-sm">{data.batchTasks.map((order: any) => <div key={order.id}>{order.orderRef} · {human(order.status)} · {order.dropArea}</div>)}</div>
          <div className="mt-2 text-xs text-ink-3">Rider acceptance is atomic for the whole batch; delivery status remains per order.</div>
        </div>}
        <div className="grid grid-cols-2 gap-3 text-sm">
          <div className="rounded-2xl bg-canvas p-3"><div className="text-[12px] font-semibold text-ink-3">Marketplace order</div><div className="font-mono text-[13px]">{t.marketplaceOrderId}</div></div>
          <div className="rounded-2xl bg-canvas p-3"><div className="text-[12px] font-semibold text-ink-3">Rider</div><div className="font-semibold">{data.rider?.name ?? "Unassigned"}</div></div>
          <div className="rounded-2xl bg-canvas p-3"><div className="text-[12px] font-semibold text-ink-3">Pickup</div>{t.pickupAddress}</div>
          <div className="rounded-2xl bg-canvas p-3"><div className="text-[12px] font-semibold text-ink-3">Drop · {t.customerName}</div>{t.dropAddress}<div className="text-ink-3">{t.customerPhone}</div></div>
        </div>
        {canManage && !terminal && <div className="flex flex-wrap gap-2">
          <button className="btn btn-primary btn-sm" onClick={openDispatch}>Manual dispatch / reassign</button>
          {["UNASSIGNABLE", "SEARCHING"].includes(t.status) && <button className="btn btn-ghost btn-sm" onClick={() => run(toast, () => adminApi(`deliveries/${id}/redispatch`, { method: "POST", body: {} }), "Dispatch restarted", reload)}>Re-run dispatch</button>}
          {["PICKED_UP", "DELIVERING"].includes(t.status) && <button className="btn btn-ghost btn-sm" onClick={async () => { const v = await prompt.ask("Force-complete (audited exception)", [{ key: "reason", label: "Justification (min 10 chars)", type: "textarea" }], { danger: true, confirm: "Force complete" }); if (v) await run(toast, () => adminApi(`deliveries/${id}/force-complete`, { method: "POST", body: v }), "Completed with exception", reload); }}>Force complete</button>}
          <button className="btn btn-danger btn-sm" onClick={async () => { const v = await prompt.ask("Cancel delivery", [{ key: "reason", label: "Reason", type: "textarea" }, ...(["PICKED_UP", "DELIVERING"].includes(t.status) ? [{ key: "force", label: "Rider has the order — confirm force cancel", type: "select" as const, options: ["no", "yes"] }] : [])], { danger: true, confirm: "Cancel delivery" }); if (v) await run(toast, () => adminApi(`deliveries/${id}/cancel`, { method: "POST", body: { reason: v.reason, force: v.force === "yes" } }), "Cancelled — Marketplace notified", reload); }}>Cancel</button>
        </div>}
        <section><h4 className="mb-2 font-bold">Assignments</h4><div className="card divide-y divide-line">{data.assignments.map((a: any) => <div key={a.id} className="flex items-center justify-between gap-3 p-3 text-sm"><div><b>{a.riderName}</b> <span className="text-ink-3">· {a.source} · {km(a.pickupDistanceM)} · {ago(a.offeredAt)}</span>{a.reason && <div className="text-[12px] text-ink-3">{a.reason}</div>}</div><Badge tone={statusTone(a.status)}>{human(a.status)}</Badge></div>)}{data.assignments.length === 0 && <div className="p-4 text-sm text-ink-3">No offers yet</div>}</div></section>
        {data.incidents.length > 0 && <section><h4 className="mb-2 font-bold">Incidents</h4><div className="card divide-y divide-line">{data.incidents.map((i: any) => <div key={i.id} className="flex items-center justify-between gap-3 p-3 text-sm"><div><b>{human(i.kind)}</b><div className="text-[12px] text-ink-3">{i.reason}</div></div><Badge tone={statusTone(i.status)}>{human(i.status)}</Badge></div>)}</div></section>}
        <section><h4 className="mb-2 font-bold">Event history</h4><div className="space-y-0">{data.events.map((e: any) => <div key={e.id} className="flex gap-3 border-l-2 border-line py-2 pl-4 text-sm"><span className="num w-14 shrink-0 text-ink-3">{clock(e.createdAt)}</span><div><b>{human(e.type)}</b>{e.toStatus && <span className="text-ink-3"> → {human(e.toStatus)}</span>}<div className="text-[12px] text-ink-3">{e.actorType}{e.payload?.reason ? ` · ${e.payload.reason}` : ""}</div></div></div>)}</div></section>
        {canSeeAudit && <p className="text-[12px] text-ink-3">Customer details are visible to operations roles only and access is audited.</p>}
      </div>)}
      <Sheet open={!!dispatchOpen} onClose={() => setDispatchOpen(null)} title="Eligible riders" tall>
        <div className="space-y-2">{dispatchOpen?.eligible.map((r: any) => <div key={r.riderId} className="flex items-center justify-between rounded-2xl border border-line p-3"><div><b>{r.name}</b><div className="text-[12px] text-ink-3">{human(r.vehicleType ?? "")} · {km(r.pickupDistanceM)} away · score {r.score}</div><div className="text-[11px] text-ink-3">Score factors: {Object.entries(r.scoreComponents ?? {}).map(([factor, value]) => `${human(factor)} ${Number(value).toFixed(2)}`).join(" · ")}</div></div><button className="btn btn-primary btn-sm" onClick={() => assign(r.riderId)}>Offer</button></div>)}
          {dispatchOpen?.eligible.length === 0 && <Empty icon="users" title="No eligible riders" body="No online, located riders satisfy dispatch constraints." />}
          {dispatchOpen?.ineligible.length > 0 && <div className="pt-3"><div className="mb-1 text-[12px] font-semibold uppercase text-ink-3">Excluded</div>{dispatchOpen.ineligible.map((r: any) => <div key={r.riderId} className="py-1 text-sm text-ink-3"><b className="text-ink-2">{r.name}</b> — {r.reasons.map(human).join(", ")}</div>)}</div>}</div>
      </Sheet>
    </Sheet>
  );
}

/* ───────────────────────── Riders ───────────────────────── */
function Riders({ toast, perms }: { toast: Toast; perms: string[] }) {
  const [q, setQ] = useState(""); const [status, setStatus] = useState("PENDING_VERIFICATION"); const [sel, setSel] = useState<string | null>(null);
  const list = useApi(`riders?q=${encodeURIComponent(q)}&status=${status}&limit=50`, 15000);
  const detail = useApi(sel ? `riders/${sel}` : null);
  const prompt = usePrompt();
  const can = (p: string) => perms.includes("*") || perms.includes(p);
  const r = detail.data?.rider;
  async function review(action: string) {
    const needReason = ["reject", "suspend", "deactivate"].includes(action);
    const fields: PField[] = [...(needReason ? [{ key: "reason", label: "Reason (shown to rider)", type: "textarea" as const }] : []), ...(action === "approve" ? [{ key: "serviceAreaId", label: "Operating service area", type: "select" as const, options: detail.data.serviceAreas.map((a: any) => a.id) }] : [])];
    const v = fields.length ? await prompt.ask(`${human(action)} rider`, fields, { danger: needReason, confirm: human(action) }) : {};
    if (!v) return;
    await run(toast, () => adminApi(`riders/${sel}/review`, { method: "POST", body: { action, reason: v.reason || undefined, serviceAreaId: v.serviceAreaId || undefined } }), `Rider ${action}d`, () => { void detail.reload(); void list.reload(); });
  }
  async function reviewDoc(docId: string, st: "VERIFIED" | "REJECTED") {
    const v = st === "REJECTED" ? await prompt.ask("Reject document", [{ key: "reason", label: "Reason", type: "textarea" }], { danger: true }) : {};
    if (v) await run(toast, () => adminApi(`riders/${sel}/documents/${docId}/review`, { method: "POST", body: { status: st, reason: (v as any).reason } }), `Document ${st.toLowerCase()}`, detail.reload);
  }
  async function reviewVehicleChange(requestId: string, action: "APPROVED" | "REJECTED") {
    const form = action === "REJECTED" ? await prompt.ask("Reject vehicle change", [{ key: "reason", label: "Reason (required)", type: "textarea" }], { danger: true, confirm: "Reject" }) : {};
    if (form) await run(toast, () => adminApi(`riders/${sel}/vehicle-changes/${requestId}/review`, { method: "POST", body: { action, reason: (form as any).reason } }), `Vehicle change ${action.toLowerCase()}`, detail.reload);
  }
  async function adjust() {
    const v = await prompt.ask("Create ledger adjustment (needs approval)", [{ key: "amount", label: "Amount in ₹ (negative to deduct)", type: "number" }, { key: "kind", label: "Type", type: "select", options: ["ADJUSTMENT", "BONUS", "REVERSAL"] }, { key: "reason", label: "Reason", type: "textarea" }]);
    if (v) await run(toast, () => adminApi("finance/adjustments", { method: "POST", body: { riderId: sel, amountPaise: Math.round(Number(v.amount) * 100), kind: v.kind, reason: v.reason } }), "Submitted for approval");
  }
  return (
    <div className="space-y-4">{prompt.node}
      <div className="flex flex-wrap gap-3"><select className="input !min-h-[44px] !w-auto" value={status} onChange={(e) => setStatus(e.target.value)}>{["", "PENDING_VERIFICATION", "APPROVED", "REGISTRATION_INCOMPLETE", "REJECTED", "SUSPENDED", "DEACTIVATED"].map((s) => <option key={s} value={s}>{s ? human(s) : "All riders"}</option>)}</select><input className="input !min-h-[44px] !w-64" placeholder="Search name or phone" value={q} onChange={(e) => setQ(e.target.value)} /></div>
      <div className="card overflow-x-auto"><table className="w-full min-w-[640px]"><thead className="border-b border-line bg-canvas/60"><tr><Th>Rider</Th><Th>Vehicle</Th><Th>Onboarding</Th><Th>Availability</Th><Th>Joined</Th></tr></thead>
        <tbody className="divide-y divide-line">{(list.data?.items ?? []).map((x: any) => <tr key={x.id} className="cursor-pointer hover:bg-canvas" onClick={() => setSel(x.id)}><Td><b>{x.fullName ?? "Unnamed"}</b><div className="text-[12px] text-ink-3">{x.phone} · {x.city ?? "—"}</div></Td><Td>{human(x.vehicleType ?? "—")}</Td><Td><Badge tone={statusTone(x.onboardingStatus)} dot>{human(x.onboardingStatus)}</Badge></Td><Td><Badge tone={statusTone(x.availability)}>{human(x.availability)}</Badge></Td><Td className="text-ink-3">{ago(x.createdAt)}</Td></tr>)}</tbody></table>
        {list.data?.items.length === 0 && <Empty icon="users" title="No riders match" />}</div>
      <Sheet open={!!sel} onClose={() => setSel(null)} title={r?.fullName ?? "Rider"} tall>
        {!r ? <div className="grid place-items-center py-16"><Spinner size={28} /></div> : (<div className="space-y-5">
          <div className="flex flex-wrap items-center gap-2"><Badge tone={statusTone(r.onboardingStatus)} dot>{human(r.onboardingStatus)}</Badge>{detail.data.availability && <Badge tone={statusTone(detail.data.availability.status)}>{human(detail.data.availability.status)}</Badge>}{r.statusReason && <span className="text-sm text-ink-3">“{r.statusReason}”</span>}</div>
          <div className="grid grid-cols-2 gap-3 text-sm">{[["Phone", r.phone], ["City", r.city], ["Vehicle", `${human(r.vehicleType ?? "—")} ${r.vehicleRegistration ?? ""}`], ["Emergency", `${r.emergencyName ?? "—"} ${r.emergencyPhone ?? ""}`], ["Bank", r.bank ? `${r.bank.holder} •••• ${r.bank.last4} (${r.bank.ifsc})` : "—"], ["Address", r.address]].map(([a, b]) => <div key={a} className="rounded-2xl bg-canvas p-3"><div className="text-[12px] font-semibold text-ink-3">{a}</div>{b || "—"}</div>)}</div>
          <div className="card flex items-center justify-between gap-3 p-4"><div><b>Safety training</b><div className="text-xs text-ink-3">{r.training?.version ?? "Not completed"}{r.training?.completedAt ? ` · ${ago(r.training.completedAt)}` : ""} · {detail.data.trainingProgress.length}/4 lessons reviewed</div></div><Badge tone={r.training?.completed ? "go" : "warn"}>{r.training?.completed ? `Passed ${r.training.score}/5` : "Required"}</Badge></div>
          {can("riders.review") && <div className="flex flex-wrap gap-2">
            {r.onboardingStatus === "PENDING_VERIFICATION" && <><button className="btn btn-go btn-sm" disabled={!r.training?.completed} title={!r.training?.completed ? "Rider must pass current safety training" : undefined} onClick={() => review("approve")}>Approve</button><button className="btn btn-danger btn-sm" onClick={() => review("reject")}>Reject</button></>}
            {r.onboardingStatus === "APPROVED" && <button className="btn btn-danger btn-sm" onClick={() => review("suspend")}>Suspend</button>}
            {r.onboardingStatus === "SUSPENDED" && <button className="btn btn-go btn-sm" onClick={() => review("reactivate")}>Reactivate</button>}
            {r.onboardingStatus !== "DEACTIVATED" && <button className="btn btn-ghost btn-sm" onClick={() => review("deactivate")}>Deactivate</button>}
            {can("finance.manage") && <button className="btn btn-ghost btn-sm" onClick={adjust}>Adjust earnings</button>}
          </div>}
          <section><h4 className="mb-2 font-bold">Documents</h4><div className="card divide-y divide-line">{detail.data.documents.filter((d: any) => d.status !== "SUPERSEDED").map((d: any) => <div key={d.id} className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm"><div><b>{human(d.kind)}</b><div className="text-[12px] text-ink-3">{d.mime} · {ago(d.createdAt)}{d.reason ? ` · ${d.reason}` : ""}</div></div>
            <div className="flex items-center gap-2"><Badge tone={statusTone(d.status)}>{human(d.status)}</Badge>{can("docs.read") && <a className="btn btn-ghost btn-sm" target="_blank" rel="noreferrer" href={`/api/admin/riders/${sel}/documents/${d.id}/file`}><Icon name="eye" size={15} />View</a>}{can("riders.review") && d.status !== "VERIFIED" && <button className="btn btn-go btn-sm" onClick={() => reviewDoc(d.id, "VERIFIED")}>Verify</button>}{can("riders.review") && d.status !== "REJECTED" && <button className="btn btn-danger btn-sm" onClick={() => reviewDoc(d.id, "REJECTED")}>Reject</button>}</div></div>)}</div></section>
          {detail.data.vehicleChanges.length > 0 && <section><h4 className="mb-2 font-bold">Vehicle change requests</h4><div className="card divide-y divide-line">{detail.data.vehicleChanges.map((v: any) => <div key={v.id} className="flex flex-wrap items-center justify-between gap-3 p-3 text-sm"><div><b>{human(v.vehicleType)} {v.vehicleRegistration ?? ""}</b><div className="text-xs text-ink-3">{ago(v.createdAt)}{v.reason ? ` · ${v.reason}` : ""}</div></div><div className="flex items-center gap-2"><Badge tone={statusTone(v.status)}>{human(v.status)}</Badge>{can("riders.review") && v.status === "PENDING" && <><button className="btn btn-go btn-sm" onClick={() => reviewVehicleChange(v.id, "APPROVED")}>Approve</button><button className="btn btn-danger btn-sm" onClick={() => reviewVehicleChange(v.id, "REJECTED")}>Reject</button></>}</div></div>)}</div></section>}
          <section><h4 className="mb-2 font-bold">Earnings</h4><div className="grid grid-cols-4 gap-2 text-center">{[["Pending", detail.data.balances.pendingPaise], ["Payable", detail.data.balances.payablePaise], ["Paid", detail.data.balances.paidPaise], ["Lifetime", detail.data.balances.lifetimePaise]].map(([a, b]) => <div key={a as string} className="rounded-2xl bg-canvas p-3"><div className="text-[11px] font-semibold text-ink-3">{a as string}</div><div className="num font-extrabold">{inr(b as number)}</div></div>)}</div></section>
          <section><h4 className="mb-2 font-bold">COD cash</h4><div className="grid grid-cols-3 gap-2 text-center">{[["Collected", detail.data.cash?.collectedPaise], ["Handed over", detail.data.cash?.handedOverPaise], ["Due (unreconciled)", detail.data.cash?.duePaise]].map(([a, b]) => <div key={a as string} className={`rounded-2xl p-3 ${b && b > 0 ? "bg-warn-50" : "bg-canvas"}`}><div className="text-[11px] font-semibold text-ink-3">{a as string}</div><div className={`num font-extrabold ${b && b > 0 ? "text-warn" : "text-go"}`}>{inr(b as number ?? 0)}</div></div>)}</div><div className="mt-2 text-xs text-ink-3">{detail.data.cash?.codDeliveries} COD deliveries · cash collected from customers is not rider earnings — it is handed back to Savour ops.</div></section>
          <section><h4 className="mb-2 font-bold">Recent deliveries</h4><div className="card divide-y divide-line">{detail.data.tasks.map((t: any) => <div key={t.id} className="flex justify-between p-3 text-sm"><span><b>{t.orderRef}</b> · {t.restaurantName}</span><Badge tone={statusTone(t.status)}>{human(t.status)}</Badge></div>)}{detail.data.tasks.length === 0 && <div className="p-4 text-sm text-ink-3">None</div>}</div></section>
        </div>)}
      </Sheet>
    </div>
  );
}

/* ───────────────────────── Finance ───────────────────────── */
function Finance({ toast, perms }: { toast: Toast; perms: string[] }) {
  const sum = useApi("finance/summary", 20000); const pay = useApi("finance/payouts?limit=50", 15000); const cash = useApi("finance/cash", 15000); const adj = useApi("finance/adjustments", 20000); const led = useApi("finance/ledger?limit=40", 20000); const bat = useApi("finance/batches", 20000);
  const [tab, setTab] = useState("payouts"); const prompt = usePrompt();
  const can = (p: string) => perms.includes("*") || perms.includes(p);
  const all = () => { void sum.reload(); void pay.reload(); void cash.reload(); void adj.reload(); void led.reload(); void bat.reload(); };
  if (!sum.data) return <div className="grid place-items-center py-24"><Spinner size={28} /></div>;
  const s = sum.data;
  return (
    <div className="space-y-6">{prompt.node}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4"><Stat label="Total earned" value={inr(s.totals.earnedPaise)} /><Stat label="Paid out" value={inr(s.totals.paidPaise)} tone="text-go" /><Stat label="Outstanding liability" value={inr(s.totals.outstandingPaise)} tone="text-warn" sub="payable + pending" /><Stat label="Unreconciled payouts" value={s.unreconciledPaid} tone={s.unreconciledPaid ? "text-warn" : ""} /></div>
      <div className={`flex items-center gap-3 rounded-2xl p-4 text-sm font-semibold ${s.reconciliation.balanced && !s.reconciliation.ridersWithNegativeBalance ? "bg-go-50 text-go" : "bg-bad-50 text-bad"}`}><Icon name={s.reconciliation.balanced ? "shield" : "alert"} />Ledger reconciliation: ledger payouts {inr(s.reconciliation.ledgerPaidPaise)} vs payout records {inr(s.reconciliation.payoutsPaidPaise)} — {s.reconciliation.balanced ? "balanced" : "MISMATCH — investigate"}{s.reconciliation.ridersWithNegativeBalance > 0 && ` · ${s.reconciliation.ridersWithNegativeBalance} riders negative`}</div>
      <div className="flex gap-2 overflow-x-auto">{["payouts", "batches", "cash", "adjustments", "ledger"].map((t) => <button key={t} onClick={() => setTab(t)} className={`btn btn-sm ${tab === t ? "btn-primary" : "btn-ghost"} capitalize`}>{t === "cash" ? "COD cash" : t}</button>)}</div>
      {tab === "payouts" && <div className="card overflow-x-auto">{!s.payoutProviderConfigured && <div className="border-b border-line bg-warn-50 p-3 text-sm text-warn">Provider payouts are not configured. Approved payouts can still be transferred manually and marked paid with a verified bank reference.</div>}<table className="w-full min-w-[760px]"><thead className="border-b border-line bg-canvas/60"><tr><Th>Rider</Th><Th>Amount</Th><Th>Status</Th><Th>Bank</Th><Th>Reference</Th><Th /></tr></thead><tbody className="divide-y divide-line">{(pay.data ?? []).map((p: any) => <tr key={p.id}><Td><b>{p.riderName}</b><div className="text-[12px] text-ink-3">{ago(p.createdAt)} · {p.requestedBy}</div></Td><Td className="num font-bold">{inr(p.amountPaise)}</Td><Td><Badge tone={statusTone(p.status)} dot>{human(p.status)}</Badge>{p.status === "PAID" && !p.reconciledAt && <span className="ml-1"><Badge tone="warn">unreconciled</Badge></span>}{p.providerStatus && <div className="mt-1 text-[11px] text-ink-3">Provider: {human(p.providerStatus)}</div>}</Td><Td className="text-[13px] text-ink-3">{p.bankSnapshot?.holder} •••• {p.bankSnapshot?.last4}<br />{p.bankSnapshot?.ifsc}</Td><Td className="font-mono text-[12px]">{p.payoutRef ?? p.providerReference ?? p.failureReason ?? "—"}</Td>
        <Td><div className="flex justify-end gap-1.5">
          {p.status === "REQUESTED" && can("finance.approve") && <button className="btn btn-ghost btn-sm" onClick={() => run(toast, () => adminApi(`finance/payouts/${p.id}/approve`, { method: "POST", body: {} }), "Approved", all)}>Approve</button>}
          {s.payoutProviderConfigured && ["APPROVED", "PROCESSING"].includes(p.status) && can("finance.manage") && <button className="btn btn-primary btn-sm" onClick={() => run(toast, () => adminApi(`finance/payouts/${p.id}/provider`, { method: "POST", body: {} }), p.status === "APPROVED" ? "Payout submitted" : "Provider status checked", all)}>{p.status === "APPROVED" ? "Send via provider" : "Check provider"}</button>}
          {p.status === "APPROVED" && can("finance.manage") && <button className="btn btn-go btn-sm" onClick={async () => { const v = await prompt.ask("Confirm bank transfer", [{ key: "payoutRef", label: "Bank transfer reference (UTR)" }], { confirm: "Mark as paid" }); if (v) await run(toast, () => adminApi(`finance/payouts/${p.id}/paid`, { method: "POST", body: v }), "Marked paid", all); }}>Mark paid</button>}
          {["REQUESTED", "APPROVED"].includes(p.status) && can("finance.manage") && <button className="btn btn-danger btn-sm" onClick={async () => { const v = await prompt.ask("Mark payout failed", [{ key: "reason", label: "Failure reason" }], { danger: true }); if (v) await run(toast, () => adminApi(`finance/payouts/${p.id}/failed`, { method: "POST", body: v }), "Marked failed", all); }}>Fail</button>}
          {p.status === "PAID" && !p.reconciledAt && can("finance.manage") && <button className="btn btn-ghost btn-sm" onClick={async () => { const v = await prompt.ask("Reconcile with bank statement", [{ key: "statementRef", label: "Statement line reference" }]); if (v) await run(toast, () => adminApi(`finance/payouts/${p.id}/reconcile`, { method: "POST", body: v }), "Reconciled", all); }}>Reconcile</button>}
        </div></Td></tr>)}</tbody></table>{pay.data?.length === 0 && <Empty icon="wallet" title="No payouts" body="Riders can request payouts from the app, or create a batch." />}</div>}
      {tab === "batches" && <div className="space-y-3">{can("finance.manage") && <button className="btn btn-primary btn-sm" onClick={async () => { const v = await prompt.ask("Create payout batch", [{ key: "note", label: "Note (optional)" }]); if (v) await run(toast, () => adminApi("finance/batches", { method: "POST", body: { note: v.note || undefined } }), "Batch created", all); }}>Create batch from payable balances</button>}
        <div className="card divide-y divide-line">{(bat.data ?? []).map((b: any) => <div key={b.id} className="flex items-center justify-between p-4"><div><b className="num">{inr(b.totalPaise)}</b><div className="text-[12px] text-ink-3">{ago(b.createdAt)} · {b.note ?? "no note"}</div></div><div className="flex items-center gap-2"><Badge tone={statusTone(b.status)}>{human(b.status)}</Badge>{b.status === "DRAFT" && can("finance.approve") && <button className="btn btn-go btn-sm" onClick={() => run(toast, () => adminApi(`finance/batches/${b.id}/approve`, { method: "POST", body: {} }), "Batch approved", all)}>Approve</button>}</div></div>)}{bat.data?.length === 0 && <Empty title="No batches" />}</div></div>}
      {tab === "cash" && <div className="space-y-4">
        <div className="grid grid-cols-3 gap-3"><Stat label="COD cash collected" value={inr(cash.data?.totals.collectedPaise ?? 0)} /><Stat label="Handed over" value={inr(cash.data?.totals.handedOverPaise ?? 0)} tone="text-go" /><Stat label="Unreconciled cash" value={inr(cash.data?.totals.duePaise ?? 0)} tone="text-warn" /></div>
        <div className="card divide-y divide-line">
          {(cash.data?.riders ?? []).map((r: any) => <div key={r.riderId} className="flex flex-wrap items-center justify-between gap-3 p-4">
            <div><b>{r.riderName ?? "Rider"}</b><div className="text-[12px] text-ink-3">{r.codDeliveries} COD deliveries · collected {inr(r.collectedPaise)} · handed over {inr(r.handedOverPaise)}</div></div>
            <div className="flex items-center gap-3"><b className="num text-warn">{inr(r.duePaise)} due</b>{can("finance.manage") && <button className="btn btn-primary btn-sm" onClick={async () => {
              const v = await prompt.ask(`Record cash received · ${r.riderName ?? "Rider"}`, [
                { key: "amount", label: `Counted amount in ₹ (up to ${inr(r.duePaise)})`, type: "number", initial: (r.duePaise / 100).toFixed(2) },
                { key: "reference", label: "Cash receipt reference" },
              ], { confirm: "Record handover" });
              if (v) await run(toast, () => adminApi(`finance/cash/${r.riderId}/reconcile`, { method: "POST", body: { amountPaise: Math.round(Number(v.amount) * 100), reference: v.reference } }), "Cash handover recorded", all);
            }}>Reconcile cash</button>}</div>
          </div>)}
          {cash.data?.riders?.length === 0 && <Empty title="No COD cash due" body="Collected cash is fully reconciled." />}
        </div>
        <section className="space-y-2"><h3 className="font-bold">Recent cash receipts</h3><div className="card divide-y divide-line">
          {(cash.data?.recentHandovers ?? []).map((h: any) => <div key={h.id} className="flex flex-wrap items-center justify-between gap-2 p-4">
            <div><b>{h.riderName}</b><div className="text-[12px] text-ink-3">{h.reference} · recorded by {h.receivedBy} · {ago(h.createdAt)}</div></div>
            <b className="num text-go">{inr(h.amountPaise)}</b>
          </div>)}
          {cash.data?.recentHandovers?.length === 0 && <Empty title="No cash receipts yet" />}
        </div></section>
        <p className="text-[12px] text-ink-3">Only record cash physically received. Each receipt reference is unique per rider and audited; cash handovers are separate from rider earnings and bank payouts.</p>
      </div>}
      {tab === "adjustments" && <div className="card divide-y divide-line">{(adj.data ?? []).map((a: any) => <div key={a.id} className="flex flex-wrap items-center justify-between gap-3 p-4"><div><b>{a.riderName}</b> <span className={`num font-extrabold ${a.amountPaise < 0 ? "text-bad" : "text-go"}`}>{inr(a.amountPaise)}</span><div className="text-[13px] text-ink-3">{human(a.kind)} · {a.reason} · by {a.makerName}</div></div><div className="flex items-center gap-2"><Badge tone={statusTone(a.status)}>{human(a.status)}</Badge>{a.status === "PENDING" && can("finance.approve") && <><button className="btn btn-go btn-sm" onClick={() => run(toast, () => adminApi(`finance/adjustments/${a.id}/approve`, { method: "POST", body: {} }), "Approved", all)}>Approve</button><button className="btn btn-ghost btn-sm" onClick={() => run(toast, () => adminApi(`finance/adjustments/${a.id}/reject`, { method: "POST", body: {} }), "Rejected", all)}>Reject</button></>}</div></div>)}{adj.data?.length === 0 && <Empty title="No adjustments" body="Create adjustments from a rider's profile. A second admin approves." />}</div>}
      {tab === "ledger" && <div className="card overflow-x-auto"><table className="w-full min-w-[640px]"><thead className="border-b border-line bg-canvas/60"><tr><Th>#</Th><Th>Rider</Th><Th>Type</Th><Th>Description</Th><Th>Amount</Th><Th>When</Th></tr></thead><tbody className="divide-y divide-line">{(led.data ?? []).map((l: any) => <tr key={l.id}><Td className="num text-ink-3">{l.id}</Td><Td>{l.riderName}</Td><Td><Badge>{human(l.kind)}</Badge></Td><Td className="text-ink-2">{l.description}</Td><Td className={`num font-bold ${l.amountPaise < 0 ? "text-ink-2" : "text-go"}`}>{inr(l.amountPaise)}</Td><Td className="text-ink-3">{ago(l.createdAt)}</Td></tr>)}</tbody></table>{led.data?.length === 0 && <Empty title="Ledger is empty" body="Entries are written when deliveries complete. The ledger is append-only." />}</div>}
    </div>
  );
}

/* ───────────────────────── Configuration ───────────────────────── */
const DISPATCH_FIELDS: [string, string, string][] = [
  ["searchRadiusM", "Initial search radius (m)", "n"], ["expandStepM", "Radius expansion per round (m)", "n"], ["maxSearchRadiusM", "Max search radius (m)", "n"], ["offerTimeoutSec", "Offer timeout (s)", "n"], ["maxOfferAttempts", "Max offers per delivery", "n"], ["maxSearchMinutes", "Max search time (min)", "n"], ["retryDelaySec", "Retry delay (s)", "n"],
  ["dispatchLeadMinutes", "Start offering N min before ready", "n"], ["maxLocationAgeSec", "Max rider location age (s)", "n"], ["maxLocationAccuracyM", "Max GPS error (m)", "n"], ["arrivalToleranceM", "Restaurant arrival geofence (m)", "n"], ["pickupToleranceM", "Pickup geofence (m)", "n"], ["deliveryToleranceM", "Delivery geofence (m)", "n"],
  ["deliveryOtpTtlMin", "Delivery OTP validity (min)", "n"], ["otpMaxAttempts", "Delivery OTP max attempts", "n"], ["customerWaitMinutes", "Customer wait before fail (min)", "n"], ["slaMinutes", "Delivery SLA (min)", "n"], ["avgSpeedKmph", "ETA average speed (km/h)", "n"], ["circuityFactor", "Road/straight-line factor", "n"], ["earningsHoldHours", "Earnings hold before payable (h)", "n"], ["minPayoutPaise", "Minimum payout (paise)", "n"],
  ["trackingIntervalActiveSec", "GPS interval on delivery (s)", "n"], ["trackingIntervalIdleSec", "GPS interval when idle (s)", "n"], ["staleRiderMinutes", "Auto-offline after silence (min)", "n"], ["locationRetentionDays", "GPS retention (days)", "n"], ["requireReadyForPickup", "Require restaurant 'ready' before pickup", "b"], ["requireProofPhoto", "Require proof-of-delivery photo", "b"],
];

function Config({ toast, perms }: { toast: Toast; perms: string[] }) {
  const { data, reload } = useApi("config"); const prompt = usePrompt(); const [d, setD] = useState<any>(null); const [prev, setPrev] = useState<any>(null);
  const can = (p: string) => perms.includes("*") || perms.includes(p);
  useEffect(() => { if (data) setD(data.dispatch); }, [data]);
  if (!data || !d) return <div className="grid place-items-center py-24"><Spinner size={28} /></div>;
  const areaFields = (a?: any): PField[] => [{ key: "city", label: "City", initial: a?.city }, { key: "state", label: "State", initial: a?.state ?? "Gujarat" }, { key: "name", label: "Name", initial: a?.name }, { key: "status", label: "Status", type: "select", options: ["ACTIVE", "PAUSED", "DISABLED"], initial: a?.status ?? "ACTIVE" }, { key: "centerLat", label: "Center latitude", type: "number", initial: a?.centerLat }, { key: "centerLng", label: "Center longitude", type: "number", initial: a?.centerLng }, { key: "radiusM", label: "Radius (m)", type: "number", initial: a?.radiusM }, { key: "polygon", label: "Polygon override (JSON [[lat,lng],…], optional)", type: "textarea", initial: a?.polygon ? JSON.stringify(a.polygon) : "" }];
  const toRegion = (v: any) => ({ ...v, centerLat: Number(v.centerLat), centerLng: Number(v.centerLng), radiusM: Number(v.radiusM), polygon: v.polygon ? JSON.parse(v.polygon) : null });
  async function editArea(a?: any) { const v = await prompt.ask(a ? "Edit service area" : "New service area", areaFields(a)); if (v) await run(toast, () => adminApi(a ? `config/areas/${a.id}` : "config/areas", { method: a ? "PUT" : "POST", body: toRegion(v) }), "Saved", reload); }
  async function editZone(z?: any) { const v = await prompt.ask(z ? "Edit zone" : "New zone", [{ key: "serviceAreaId", label: "Service area", type: "select", options: data.areas.map((a: any) => a.id), initial: z?.serviceAreaId ?? data.areas[0]?.id }, ...areaFields(z).filter((f) => !["city", "state"].includes(f.key))]); if (v) await run(toast, () => adminApi(z ? `config/zones/${z.id}` : "config/zones", { method: z ? "PUT" : "POST", body: toRegion(v) }), "Saved", reload); }
  async function editRule(r?: any) {
    const v = await prompt.ask(r ? "Edit rule" : "New compensation rule", [{ key: "name", label: "Name", initial: r?.name }, { key: "kind", label: "Kind", type: "select", options: ["BASE", "PER_KM", "PEAK", "CAMPAIGN", "CANCELLATION"], initial: r?.kind ?? "BASE" }, { key: "params", label: "Parameters (JSON)", type: "textarea", initial: r ? JSON.stringify(r.params) : '{"amountPaise":3000}' }, { key: "priority", label: "Priority (lower first)", type: "number", initial: String(r?.priority ?? 100) }, { key: "active", label: "Active", type: "select", options: ["true", "false"], initial: String(r?.active ?? true) }]);
    if (v) await run(toast, () => adminApi(r ? `config/compensation/${r.id}` : "config/compensation", { method: r ? "PUT" : "POST", body: { name: v.name, kind: v.kind, params: JSON.parse(v.params), priority: Number(v.priority), active: v.active === "true" } }), "Saved", reload);
  }
  async function preview() { const v = await prompt.ask("Preview compensation", [{ key: "d", label: "Delivery distance (km)", type: "number", initial: "3.5" }, { key: "p", label: "Pickup distance (km)", type: "number", initial: "1.2" }]); if (v) try { setPrev(await adminApi("config/compensation/preview", { method: "POST", body: { deliveryDistanceM: Number(v.d) * 1000, pickupDistanceM: Number(v.p) * 1000 } })); } catch (e) { toast(e instanceof ApiFail ? e.message : "Failed", "err"); } }
  return (
    <div className="space-y-8">{prompt.node}
      <section><div className="mb-3 flex items-center justify-between"><h3 className="text-lg font-extrabold">Service areas &amp; zones</h3>{can("config.areas") && <div className="flex gap-2"><button className="btn btn-ghost btn-sm" onClick={() => editArea()}>New area</button><button className="btn btn-ghost btn-sm" onClick={() => editZone()}>New zone</button></div>}</div>
        <div className="grid gap-3 lg:grid-cols-2">{data.areas.map((a: any) => <div key={a.id} className="card p-4"><div className="flex items-start justify-between"><div><div className="font-bold">{a.name}</div><div className="text-sm text-ink-3">{a.city}, {a.state} · {km(a.radiusM)} radius{a.polygon ? " · polygon" : ""}</div></div><div className="flex items-center gap-2"><Badge tone={statusTone(a.status)} dot>{a.status}</Badge>{can("config.areas") && <button className="btn btn-ghost btn-sm" onClick={() => editArea(a)}>Edit</button>}</div></div>
          <div className="mt-3 space-y-1.5">{data.zones.filter((z: any) => z.serviceAreaId === a.id).map((z: any) => <div key={z.id} className="flex items-center justify-between rounded-xl bg-canvas px-3 py-2 text-sm"><span>{z.name} · {km(z.radiusM)}</span><span className="flex items-center gap-2"><Badge tone={statusTone(z.status)}>{z.status}</Badge>{can("config.areas") && <button className="font-semibold text-info" onClick={() => editZone(z)}>Edit</button>}</span></div>)}</div></div>)}</div></section>
      <section><div className="mb-3 flex items-center justify-between"><h3 className="text-lg font-extrabold">Rider compensation rules</h3><div className="flex gap-2"><button className="btn btn-ghost btn-sm" onClick={preview}>Preview</button>{can("config.comp") && <button className="btn btn-ghost btn-sm" onClick={() => editRule()}>New rule</button>}</div></div>
        {prev && <div className="mb-3 rounded-2xl bg-go-50 p-4 text-sm"><b className="num text-lg text-go">{inr(prev.totalPaise)}</b> {prev.lines.map((l: any) => <span key={l.ruleId} className="ml-3 text-ink-2">{l.label}: {inr(l.amountPaise)}</span>)}</div>}
        <div className="card divide-y divide-line">{data.rules.map((r: any) => <div key={r.id} className="flex flex-wrap items-center justify-between gap-3 p-4"><div><b>{r.name}</b> <Badge>{r.kind}</Badge><div className="font-mono text-[12px] text-ink-3">{JSON.stringify(r.params)}</div></div><div className="flex items-center gap-2"><Badge tone={r.active ? "go" : "neutral"}>{r.active ? "Active" : "Off"}</Badge>{can("config.comp") && <button className="btn btn-ghost btn-sm" onClick={() => editRule(r)}>Edit</button>}</div></div>)}</div>
        <p className="mt-2 text-[12px] text-ink-3">Rider compensation is independent of customer delivery fees. Initial rules are editable starting points — review before launch.</p></section>
      <section><div className="mb-3 flex items-center justify-between"><h3 className="text-lg font-extrabold">Dispatch &amp; operations</h3>{can("config.dispatch") && <button className="btn btn-primary btn-sm" onClick={() => run(toast, () => adminApi("config/dispatch", { method: "PUT", body: d }), "Dispatch settings saved", reload)}>Save changes</button>}</div>
        <div className="card grid gap-4 p-5 sm:grid-cols-2 xl:grid-cols-3">{DISPATCH_FIELDS.map(([k, l, t]) => t === "b" ? <label key={k} className="flex items-center gap-3 text-sm font-medium"><input type="checkbox" className="h-5 w-5" checked={!!d[k]} onChange={(e) => setD({ ...d, [k]: e.target.checked })} />{l}</label> : <Field key={k} label={l}><input className="input !min-h-[44px]" type="number" step="any" value={d[k]} onChange={(e) => setD({ ...d, [k]: Number(e.target.value) })} /></Field>)}</div>
        <div className="card mt-4 grid gap-4 p-5 sm:grid-cols-2 xl:grid-cols-5">{Object.entries(d.weights).map(([k, v]) => <Field key={k} label={`Weight · ${human(k)}`}><input className="input !min-h-[44px]" type="number" step="0.5" value={v as number} onChange={(e) => setD({ ...d, weights: { ...d.weights, [k]: Number(e.target.value) } })} /></Field>)}</div></section>
      <section><h3 className="mb-3 text-lg font-extrabold">Notification channels</h3><div className="card overflow-x-auto"><table className="w-full"><thead className="border-b border-line bg-canvas/60"><tr><Th>Event</Th><Th>In-app</Th><Th>Push</Th><Th>SMS</Th></tr></thead><tbody className="divide-y divide-line">{Object.entries(data.notifications).filter(([k]) => !["ADMIN_ALERT", "MERCHANT_UPDATE"].includes(k)).map(([k, ch]: any) => <tr key={k}><Td>{human(k)}</Td>{["IN_APP", "PUSH", "SMS"].map((c) => <Td key={c}><input type="checkbox" className="h-5 w-5" disabled={!can("config.dispatch")} checked={ch.includes(c)} onChange={async (e) => { const next = e.target.checked ? [...ch, c] : ch.filter((x: string) => x !== c); await run(toast, () => adminApi("config/notifications", { method: "PUT", body: { [k]: next } }), "Updated", reload); }} /></Td>)}</tr>)}</tbody></table></div>
        <p className="mt-2 text-[12px] text-ink-3">Push and SMS require provider credentials (see System). Undeliverable messages are recorded as “not configured”, never silently dropped.</p></section>
    </div>
  );
}

/* ───────────────────────── Support / Audit / System ───────────────────────── */
function Support({ toast }: { toast: Toast }) {
  const [status, setStatus] = useState(""); const list = useApi(`support/tickets?status=${status}`, 15000); const [sel, setSel] = useState<string | null>(null); const det = useApi(sel ? `support/tickets/${sel}` : null); const [reply, setReply] = useState("");
  const actionKey = useRef<string | null>(null);
  async function send(st?: string) {
    if (!actionKey.current) actionKey.current = crypto.randomUUID();
    const key = actionKey.current;
    await run(toast, () => adminApi(`support/tickets/${sel}/reply`, { method: "POST", body: { body: reply || undefined, status: st }, headers: { "Idempotency-Key": key } }), "Updated", () => { actionKey.current = null; setReply(""); void det.reload(); void list.reload(); });
  }
  return (<div className="space-y-4"><select className="input !min-h-[44px] !w-auto" value={status} onChange={(e) => setStatus(e.target.value)}>{["", "OPEN", "IN_PROGRESS", "RESOLVED", "CLOSED"].map((s) => <option key={s} value={s}>{s ? human(s) : "All"}</option>)}</select>
    <div className="card divide-y divide-line">{(list.data ?? []).map((t: any) => <button key={t.id} onClick={() => setSel(t.id)} className="flex w-full items-center justify-between gap-3 p-4 text-left hover:bg-canvas"><div><b>{t.subject}</b><div className="text-[12px] text-ink-3">{t.riderName} · {human(t.category)}{t.orderRef ? ` · Order ${t.orderRef}` : ""} · {ago(t.updatedAt)}</div></div><div className="flex gap-2">{t.priority !== "NORMAL" && <Badge tone="bad">{t.priority}</Badge>}<Badge tone={statusTone(t.status)}>{human(t.status)}</Badge></div></button>)}{list.data?.length === 0 && <Empty icon="help" title="No tickets" />}</div>
    <Sheet open={!!sel} onClose={() => setSel(null)} title={det.data?.ticket.subject} tall><div className="mb-3 text-sm text-ink-3">{det.data?.riderName}{det.data?.orderRef ? ` · Order ${det.data.orderRef}` : ""}</div><div className="space-y-2">{det.data?.messages.map((m: any) => <div key={m.id} className={`max-w-[88%] rounded-2xl p-3 text-sm ${m.authorType === "ADMIN" ? "ml-auto bg-ink text-white" : "bg-canvas"}`}>{m.body}<div className="mt-1 text-[11px] opacity-60">{m.authorType} · {ago(m.createdAt)}</div></div>)}</div>
      <textarea className="input mt-4 py-3" rows={3} placeholder="Reply to rider…" value={reply} onChange={(e) => setReply(e.target.value)} /><div className="mt-3 flex flex-wrap gap-2"><button className="btn btn-primary btn-sm" disabled={!reply} onClick={() => send()}>Send reply</button><button className="btn btn-go btn-sm" onClick={() => send("RESOLVED")}>Resolve</button><button className="btn btn-ghost btn-sm" onClick={() => send("CLOSED")}>Close</button></div></Sheet></div>);
}

function Benefits({ toast }: { toast: Toast }) {
  const prompt = usePrompt();
  const programs = useApi("benefits/programs", 30000);
  const requests = useApi("benefits/requests", 15000);
  async function createProgram() {
    const form = await prompt.ask("Add rider benefit", [
      { key: "name", label: "Program name" },
      { key: "kind", label: "Type", type: "select", options: ["INSURANCE", "VEHICLE_RENTAL", "MEDICAL", "OTHER"] },
      { key: "providerName", label: "Provider (optional)" },
      { key: "description", label: "Description", type: "textarea" },
      { key: "eligibility", label: "Eligibility", type: "textarea" },
      { key: "contactUrl", label: "HTTPS contact URL (optional)" },
      { key: "contactPhone", label: "Contact phone (optional)" },
    ]);
    if (!form) return;
    await run(toast, () => adminApi("benefits/programs", { method: "POST", body: { ...form, providerName: form.providerName || null, contactUrl: form.contactUrl || null, contactPhone: form.contactPhone || null, status: "ACTIVE" } }), "Benefit added", () => { void programs.reload(); });
  }
  async function updateRequest(id: string, status: string) {
    const fields: PField[] = [{ key: "note", label: status === "DECLINED" ? "Reason (required)" : "Update for rider (optional)", type: "textarea" }];
    const form = await prompt.ask(`${human(status)} benefit request`, fields, { danger: status === "DECLINED", confirm: human(status) });
    if (!form) return;
    await run(toast, () => adminApi(`benefits/requests/${id}`, { method: "POST", body: { status, note: form.note || undefined } }), "Request updated", () => { void requests.reload(); });
  }
  return <div className="space-y-6">{prompt.node}
    <div className="flex items-center justify-between"><div><h2 className="text-xl font-extrabold">Benefit programs</h2><p className="text-sm text-ink-3">List only offers with verified partner terms; requests are not proof of insurance or enrollment.</p></div><button className="btn btn-primary btn-sm" onClick={createProgram}>Add program</button></div>
    <div className="grid gap-3 md:grid-cols-2">{(programs.data ?? []).map((p: any) => <div key={p.id} className="card p-4"><div className="flex items-start justify-between gap-3"><div><b>{p.name}</b><div className="text-xs text-ink-3">{human(p.kind)} · {p.providerName ?? "Provider not set"}</div></div><Badge tone={p.status === "ACTIVE" ? "go" : "warn"}>{human(p.status)}</Badge></div><p className="mt-3 text-sm">{p.description}</p><p className="mt-2 text-xs text-ink-3">Eligibility: {p.eligibility}</p><button className="btn btn-ghost btn-sm mt-3" onClick={async () => { const status = await prompt.ask("Change benefit status", [{ key: "status", label: "Status", type: "select", options: ["ACTIVE", "PAUSED", "CLOSED"], initial: p.status }]); if (status) await run(toast, () => adminApi(`benefits/programs/${p.id}`, { method: "PUT", body: { ...p, status: status.status } }), "Program updated", () => { void programs.reload(); }); }}>Edit status</button></div>)}</div>
    <section className="space-y-3"><h2 className="text-xl font-extrabold">Rider requests</h2><div className="card divide-y divide-line">{(requests.data ?? []).map((r: any) => <div key={r.id} className="flex flex-wrap items-center justify-between gap-3 p-4"><div><b>{r.benefitName}</b><div className="text-sm text-ink-3">{r.riderName} · {r.phone} · {ago(r.createdAt)}</div>{r.riderNote && <div className="mt-1 text-sm">{r.riderNote}</div>}{r.adminNote && <div className="mt-1 text-xs text-ink-3">Last note: {r.adminNote}</div>}</div><div className="flex flex-wrap items-center gap-2"><Badge tone={statusTone(r.status)}>{human(r.status)}</Badge>{r.status === "REQUESTED" && <button className="btn btn-ghost btn-sm" onClick={() => updateRequest(r.id, "CONTACTED")}>Contacted</button>}{["REQUESTED", "CONTACTED"].includes(r.status) && <button className="btn btn-go btn-sm" onClick={() => updateRequest(r.id, "ENROLLED")}>Enrolled</button>}{["REQUESTED", "CONTACTED"].includes(r.status) && <button className="btn btn-danger btn-sm" onClick={() => updateRequest(r.id, "DECLINED")}>Decline</button>}{r.status === "ENROLLED" && <button className="btn btn-ghost btn-sm" onClick={() => updateRequest(r.id, "CLOSED")}>Close</button>}</div></div>)}{requests.data?.length === 0 && <Empty icon="help" title="No benefit requests" />}</div></section>
  </div>;
}

function Incentives({ toast }: { toast: Toast }) {
  const { data, reload } = useApi("incentives", 30000);
  if (!data) return <div className="grid place-items-center py-24"><Spinner size={28} /></div>;
  return <IncentivesEditor key={`${data.referral.referralRewardPaise}:${data.referral.referralDeliveriesToQualify}`} data={data} reload={reload} toast={toast} />;
}

function IncentivesEditor({ data, reload, toast }: { data: any; reload: () => void; toast: Toast }) {
  const prompt = usePrompt();
  const campaignKey = useRef<string | null>(null);
  const [refReward, setRefReward] = useState(String(data.referral.referralRewardPaise / 100));
  const [refDeliveries, setRefDeliveries] = useState(String(data.referral.referralDeliveriesToQualify));
  async function saveReferral() {
    await run(toast, () => adminApi("incentives/referral", { method: "PUT", body: { referralRewardPaise: Math.round(Number(refReward || 0) * 100), referralDeliveriesToQualify: Number(refDeliveries) } }), "Referral settings saved", reload);
  }
  async function editCampaign(existing?: any) {
    const now = new Date();
    const fields: PField[] = [
      { key: "name", label: "Campaign name", initial: existing?.name },
      { key: "description", label: "Rider-facing description", type: "textarea", initial: existing?.description },
      { key: "deliveryTarget", label: "Completed deliveries required", type: "number", initial: String(existing?.deliveryTarget ?? "") },
      { key: "reward", label: "Reward amount (₹; configured value)", type: "number", initial: existing ? String(existing.rewardPaise / 100) : "" },
      { key: "startsAt", label: "Starts at", type: "datetime-local", initial: existing ? new Date(existing.startsAt).toISOString().slice(0, 16) : now.toISOString().slice(0, 16) },
      { key: "endsAt", label: "Ends at", type: "datetime-local", initial: existing ? new Date(existing.endsAt).toISOString().slice(0, 16) : new Date(now.getTime() + 86400000).toISOString().slice(0, 16) },
      { key: "active", label: "Status", type: "select", options: ["true", "false"], initial: String(existing?.active ?? false) },
    ];
    const v = await prompt.ask(existing ? "Edit incentive campaign" : "Create incentive campaign", fields, { confirm: "Save campaign" });
    if (!v) return;
    if (!existing && !campaignKey.current) campaignKey.current = crypto.randomUUID();
    const key = campaignKey.current;
    await run(toast, () => adminApi(existing ? `incentives/campaigns/${existing.id}` : "incentives/campaigns", {
      method: existing ? "PUT" : "POST",
      body: { name: v.name, description: v.description, deliveryTarget: Number(v.deliveryTarget), rewardPaise: Math.round(Number(v.reward) * 100), startsAt: new Date(v.startsAt).toISOString(), endsAt: new Date(v.endsAt).toISOString(), active: v.active === "true" },
      ...(!existing ? { headers: { "Idempotency-Key": key! } } : {}),
    }), "Campaign saved", () => { if (!existing) campaignKey.current = null; reload(); });
  }
  return <div className="space-y-6">{prompt.node}
    <section className="card space-y-3 p-5"><h2 className="text-xl font-extrabold">Referral reward configuration</h2><p className="text-sm text-ink-3">Rewards are credited to the internal rider ledger after the referred rider reaches the delivery threshold. Zero disables referral rewards. Ledger credits do not confirm an external funds transfer.</p>
      <div className="grid gap-3 sm:grid-cols-2"><Field label="Reward per qualified referral (₹)"><input className="input" type="number" min="0" step="0.01" value={refReward} onChange={(e) => setRefReward(e.target.value)} /></Field><Field label="Referred rider deliveries required"><input className="input" type="number" min="1" max="100" step="1" value={refDeliveries} onChange={(e) => setRefDeliveries(e.target.value)} /></Field></div>
      <button className="btn btn-primary btn-sm" onClick={saveReferral}>Save referral settings</button>
    </section>
    <section className="space-y-3"><div className="flex items-center justify-between"><div><h2 className="text-xl font-extrabold">Delivery milestone campaigns</h2><p className="text-sm text-ink-3">No default payout rates are set. Configure campaign amount and dates explicitly before activation.</p></div><button className="btn btn-primary btn-sm" onClick={() => editCampaign()}>New campaign</button></div>
      <div className="card divide-y divide-line">{(data.campaigns ?? []).map((c: any) => <div key={c.id} className="flex flex-wrap items-center justify-between gap-3 p-4"><div><b>{c.name}</b><div className="text-sm text-ink-3">{c.deliveryTarget} deliveries · {inr(c.rewardPaise)} · {new Date(c.startsAt).toLocaleString()} – {new Date(c.endsAt).toLocaleString()}</div><div className="text-xs text-ink-3">{c.description}</div></div><div className="flex items-center gap-2"><Badge tone={c.active ? "go" : "neutral"}>{c.active ? "Active" : "Paused"}</Badge><button className="btn btn-ghost btn-sm" onClick={() => editCampaign(c)}>Edit</button></div></div>)}{data.campaigns?.length === 0 && <div className="p-5 text-sm text-ink-3">No campaigns configured.</div>}</div>
    </section>
  </div>;
}

function Incidents({ toast, canManage }: { toast: Toast; canManage: boolean }) {
  const [st, setSt] = useState("OPEN"); const { data, reload } = useApi(`incidents?status=${st}`, 10000); const sos = useApi(canManage ? `safety/sos?status=${st}` : null, 10000); const prompt = usePrompt();
  async function updateSos(id: string, status: "ACKNOWLEDGED" | "RESOLVED") {
    const form = status === "RESOLVED" ? await prompt.ask("Resolve SOS alert", [{ key: "resolution", label: "Operations follow-up notes", type: "textarea" }], { confirm: "Resolve" }) : {};
    if (form) await run(toast, () => adminApi(`safety/sos/${id}`, { method: "POST", body: { status, resolution: (form as any).resolution } }), "SOS status updated", () => { void sos.reload(); });
  }
  return (<div className="space-y-4">{prompt.node}<select className="input !min-h-[44px] !w-auto" value={st} onChange={(e) => setSt(e.target.value)}>{["OPEN", "ACKNOWLEDGED", "ESCALATED", "RESOLVED", ""].map((s) => <option key={s} value={s}>{s ? human(s) : "All"}</option>)}</select>
    {canManage && <section><h2 className="mb-2 text-lg font-extrabold">Rider SOS alerts</h2><p className="mb-3 text-xs text-ink-3">These are operations notifications only; they do not represent contact with emergency services or a guaranteed response.</p><div className="card divide-y divide-line">{(sos.data ?? []).map((a: any) => <div key={a.id} className="flex flex-wrap items-center justify-between gap-3 p-4"><div><div className="flex items-center gap-2"><b>Rider SOS</b><Badge tone="bad">Immediate attention requested</Badge><Badge tone={statusTone(a.status)}>{human(a.status)}</Badge></div><div className="mt-1 text-sm text-ink-3">{a.riderName ?? "Rider"}{a.orderRef ? ` · Order ${a.orderRef}` : " · No active delivery"} · {ago(a.createdAt)}</div>{a.lat !== null && a.lng !== null && <a className="mt-1 inline-block text-sm font-semibold text-info" href={`https://www.google.com/maps?q=${a.lat},${a.lng}`} target="_blank" rel="noreferrer">View reported location{a.locationRecordedAt ? ` · ${ago(a.locationRecordedAt)}` : ""}</a>}</div><div className="flex gap-2">{a.status === "OPEN" && <button className="btn btn-ghost btn-sm" onClick={() => updateSos(a.id, "ACKNOWLEDGED")}>Acknowledge</button>}{a.status !== "RESOLVED" && <button className="btn btn-go btn-sm" onClick={() => updateSos(a.id, "RESOLVED")}>Resolve</button>}</div></div>)}{sos.data?.length === 0 && <div className="p-4 text-sm text-ink-3">No rider SOS alerts for this status.</div>}</div></section>}
    <div className="card divide-y divide-line">{(data ?? []).map((i: any) => <div key={i.id} className="flex flex-wrap items-center justify-between gap-3 p-4"><div><div className="flex items-center gap-2"><b>{human(i.kind)}</b><Badge tone={statusTone(i.severity)}>{i.severity}</Badge></div><div className="text-sm text-ink-3">{i.orderRef ?? "—"} · {i.riderName ?? "—"} · {i.reason} · {ago(i.createdAt)}</div>{i.resolution && <div className="text-sm text-go">Resolution: {i.resolution}</div>}</div>
      <div className="flex items-center gap-2"><Badge tone={statusTone(i.status)}>{human(i.status)}</Badge>{canManage && i.status !== "RESOLVED" && <>{i.status === "OPEN" && <button className="btn btn-ghost btn-sm" onClick={() => run(toast, () => adminApi(`incidents/${i.id}`, { method: "POST", body: { status: "ACKNOWLEDGED" } }), "Acknowledged", reload)}>Acknowledge</button>}<button className="btn btn-go btn-sm" onClick={async () => { const v = await prompt.ask("Resolve incident", [{ key: "resolution", label: "Resolution notes", type: "textarea" }]); if (v) await run(toast, () => adminApi(`incidents/${i.id}`, { method: "POST", body: { status: "RESOLVED", resolution: v.resolution } }), "Resolved", reload); }}>Resolve</button></>}</div></div>)}{data?.length === 0 && <Empty icon="shield" title="Nothing here" />}</div></div>);
}

function SystemAudit() {
  const sys = useApi("system", 10000); const audit = useApi("audit?limit=60", 20000);
  const s = sys.data;
  return (<div className="space-y-6">{s && <><div className="grid grid-cols-2 gap-3 md:grid-cols-4"><Stat label="Dispatch failures" value={s.dispatchFailures} tone={s.dispatchFailures ? "text-bad" : ""} /><Stat label="Marketplace events queued" value={s.outbound.pending} tone={s.outbound.pending ? "text-warn" : ""} sub={s.outbound.note ?? `${s.outbound.failed} failed`} /><Stat label="Stale-GPS riders" value={s.staleGpsRiders} tone={s.staleGpsRiders ? "text-warn" : ""} /><Stat label="Payout failures" value={s.payoutFailures} /><Stat label="Notification failures" value={s.notifications.failed} sub={`${s.notifications.notConfigured} not configured`} /><Stat label="Admin login failures · 1h" value={s.adminLoginFailures1h} /><Stat label="GPS rows stored" value={s.locationRows} sub="retention enforced" /></div>
    <div className="card p-5"><h4 className="mb-3 font-bold">Integrations</h4><div className="grid gap-2 sm:grid-cols-2">{([["Marketplace → Delivery (signed requests)", s.integrations.marketplaceInbound], ["Delivery → Marketplace events", s.integrations.marketplaceEventsOutbound], ["Merchant API", s.integrations.merchantApi], ["SMS provider (MSG91)", s.integrations.sms], ["Push provider (FCM)", s.integrations.push], ["Rider navigation routing", s.integrations.routing]] as [string, boolean][]).map(([l, ok]) => <div key={l} className="flex items-center justify-between rounded-xl bg-canvas px-4 py-3 text-sm"><span>{l}</span><Badge tone={ok ? "go" : "warn"} dot>{ok ? "Configured" : "Needs activation"}</Badge></div>)}</div>{s.integrations.devOtpEnabled && <p className="mt-3 rounded-xl bg-warn-50 p-3 text-sm text-warn">Development OTP mode is ON — OTPs are returned in API responses. Never enable in production.</p>}</div></>}
    <div className="card overflow-x-auto"><div className="border-b border-line p-4 font-bold">Audit log</div><table className="w-full min-w-[640px]"><tbody className="divide-y divide-line">{(audit.data ?? []).map((a: any) => <tr key={a.id}><Td className="num text-ink-3">{clock(a.createdAt)}</Td><Td><b>{a.action}</b></Td><Td className="text-ink-3">{a.actorType}{a.actorId ? ` ${String(a.actorId).slice(0, 8)}` : ""}</Td><Td className="font-mono text-[12px] text-ink-3">{a.entityType} {a.entityId ? String(a.entityId).slice(0, 8) : ""}</Td></tr>)}</tbody></table></div></div>);
}

/* ───────────────────────── Shell ───────────────────────── */
const NAV: [string, string, string, string][] = [
  ["overview", "grid", "Overview", "deliveries.read"], ["deliveries", "bag", "Deliveries", "deliveries.read"], ["insights", "bolt", "Dispatch insights", "deliveries.read"], ["riders", "users", "Riders", "riders.read"], ["incidents", "alert", "Incidents", "deliveries.read"],
  ["finance", "rupee", "Finance", "finance.read"], ["incentives", "bolt", "Rider incentives", "config.comp"], ["support", "help", "Support", "support.manage"], ["benefits", "shield", "Benefits", "support.manage"], ["config", "settings", "Configuration", "config.read"], ["system", "shield", "System & audit", "audit.read"],
];

export default function AdminApp({ loginDisabled = false }: { loginDisabled?: boolean }) {
  const [me, setMe] = useState<any>(null); const [ready, setReady] = useState(false); const [view, setView] = useState("overview"); const [task, setTask] = useState<string | null>(null); const [menu, setMenu] = useState(false);
  const { toast, node } = useToast(); const mounted = useRef(false);
  useEffect(() => { if (loginDisabled || mounted.current) return; mounted.current = true; adminApi("auth/me", { retries: 0 }).then(setMe).catch(() => undefined).finally(() => setReady(true)); const o = () => setMe(null); window.addEventListener("savour:admin-signed-out", o); return () => window.removeEventListener("savour:admin-signed-out", o); }, [loginDisabled]);
  if (loginDisabled) return <div className="grid min-h-dvh place-items-center bg-ink px-5"><div className="w-full max-w-sm rounded-3xl bg-white p-8 shadow-[var(--shadow-float)]"><Logo /><h1 className="mt-8 text-2xl font-extrabold tracking-tight">Admin access temporarily unavailable</h1><p className="mt-2 text-sm text-ink-3">The operations console is temporarily offline. Please try again later.</p></div></div>;
  if (!ready) return <div className="grid min-h-dvh place-items-center"><Spinner size={28} /></div>;
  if (!me) return <Login onDone={setMe} />;
  const perms: string[] = me.permissions; const has = (p: string) => perms.includes("*") || perms.includes(p);
  const items = NAV.filter(([, , , p]) => has(p));
  const cur = items.find(([k]) => k === view) ?? items[0];
  return (
    <div className="min-h-dvh lg:grid lg:grid-cols-[250px_1fr]">
      {node}
      <aside className={`${menu ? "fixed inset-0 z-40 block" : "hidden"} bg-ink p-5 text-white lg:static lg:block`}>
        <Logo light /><nav className="mt-8 space-y-1">{items.map(([k, i, l]) => <button key={k} onClick={() => { setView(k); setMenu(false); }} className={`flex w-full items-center gap-3 rounded-xl px-3.5 py-3 text-[15px] font-semibold ${cur[0] === k ? "bg-white text-ink" : "text-white/70 hover:bg-white/10"}`}><Icon name={i} size={19} />{l}</button>)}</nav>
        <div className="absolute inset-x-5 bottom-5 rounded-2xl bg-white/10 p-4 text-sm"><div className="font-semibold">{me.admin.name}</div><div className="text-white/60">{human(me.admin.role)}</div><button className="mt-3 flex items-center gap-2 font-semibold text-white/80" onClick={async () => { await adminApi("auth/logout", { method: "POST", body: {} }); setMe(null); }}><Icon name="logout" size={16} />Sign out</button></div>
      </aside>
      <main className="min-w-0 p-5 lg:p-8">
        <div className="mb-6 flex items-center justify-between"><div className="flex items-center gap-3"><button className="grid h-11 w-11 place-items-center rounded-xl bg-white shadow-[var(--shadow-card)] lg:hidden" onClick={() => setMenu(!menu)}><Icon name={menu ? "x" : "list"} /></button><h1 className="text-3xl font-extrabold tracking-tight">{cur[2]}</h1></div><Badge tone="go" dot>Live · Bharuch</Badge></div>
        {cur[0] === "overview" && <Overview perms={perms} openTask={setTask} toast={toast} />}
        {cur[0] === "deliveries" && <Deliveries openTask={setTask} toast={toast} canManage={has("deliveries.manage")} />}
        {cur[0] === "insights" && <DispatchInsights />}
        {cur[0] === "riders" && <Riders toast={toast} perms={perms} />}
        {cur[0] === "incidents" && <Incidents toast={toast} canManage={has("incidents.manage")} />}
        {cur[0] === "finance" && <Finance toast={toast} perms={perms} />}
        {cur[0] === "incentives" && <Incentives toast={toast} />}
        {cur[0] === "support" && <Support toast={toast} />}
        {cur[0] === "benefits" && <Benefits toast={toast} />}
        {cur[0] === "config" && <Config toast={toast} perms={perms} />}
        {cur[0] === "system" && <SystemAudit />}
      </main>
      <TaskSheet id={task} onClose={() => setTask(null)} toast={toast} canManage={has("deliveries.manage")} canSeeAudit={has("audit.read")} />
    </div>
  );
}
