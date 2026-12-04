"use client";
/* eslint-disable @typescript-eslint/no-explicit-any */
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiFail, ago, human, inr, riderApi } from "@/lib/client-api";
import { Badge, Empty, Field, Icon, Sheet, Spinner, statusTone } from "@/components/ui";

type Toast = (t: string, tone?: "ok" | "err") => void;

/* ───────────────────────── Earnings ───────────────────────── */
export function EarningsTab({ toast }: { toast: Toast }) {
  const [data, setData] = useState<any>(null);
  const [performance, setPerformance] = useState<any>(null);
  const [incentives, setIncentives] = useState<any>(null);
  const [ledger, setLedger] = useState<any[]>([]);
  const [payouts, setPayouts] = useState<any[]>([]);
  const [cash, setCash] = useState<any>(null);
  const [period, setPeriod] = useState<"today" | "week" | "month">("today");
  const [busy, setBusy] = useState(false);
  const [view, setView] = useState<"ledger" | "payouts">("ledger");
  const load = useCallback(async () => {
    try { const [d, l, p, c, perf, inc] = await Promise.all([riderApi<any>("earnings"), riderApi<any[]>("ledger"), riderApi<any[]>("payouts"), riderApi<any>("cash"), riderApi<any>("performance"), riderApi<any>("incentives")]); setData(d); setLedger(l); setPayouts(p); setCash(c); setPerformance(perf); setIncentives(inc); } catch (e) { toast(e instanceof ApiFail ? e.message : "Failed to load", "err"); }
  }, [toast]);
  useEffect(() => { void load(); }, [load]);
  if (!data) return <div className="grid place-items-center py-20"><Spinner size={28} /></div>;
  const p = data[period]; const b = data.balances;
  const open = payouts.find((x) => ["REQUESTED", "APPROVED", "PROCESSING"].includes(x.status));
  async function request() {
    setBusy(true);
    try { await riderApi("payouts/request", { method: "POST", body: {}, retries: 0 }); toast("Payout requested. You'll be notified once it's sent."); await load(); }
    catch (e) { toast(e instanceof ApiFail ? e.message : "Failed", "err"); } finally { setBusy(false); }
  }
  const kinds: [string, string][] = [["DELIVERY_BASE", "Delivery pay"], ["DELIVERY_DISTANCE", "Distance"], ["INCENTIVE_PEAK", "Peak incentive"], ["INCENTIVE_CAMPAIGN", "Campaign"], ["BONUS", "Bonus"], ["TIP", "Tips"], ["CANCELLATION_COMP", "Cancellation"], ["ADJUSTMENT", "Adjustments"], ["REVERSAL", "Reversals"]];
  return (
    <div className="space-y-4 pb-6">
      <div className="flex rounded-2xl bg-line/60 p-1">{(["today", "week", "month"] as const).map((k) => <button key={k} onClick={() => setPeriod(k)} className={`flex-1 rounded-xl py-2.5 text-sm font-bold capitalize ${period === k ? "bg-white shadow-sm" : "text-ink-3"}`}>{k === "week" ? "This week" : k === "month" ? "This month" : "Today"}</button>)}</div>
      <div className="rounded-3xl bg-ink p-6 text-white">
        <div className="text-sm font-medium text-white/60">Earnings</div>
        <div className="num mt-1 text-5xl font-extrabold tracking-tight">{inr(p.totalPaise)}</div>
        <div className="mt-3 flex gap-6 text-sm text-white/70"><span><b className="num text-white">{p.deliveries}</b> deliveries</span><span><b className="num text-white">{p.deliveries ? inr(Math.round(p.totalPaise / p.deliveries)) : "—"}</b> / delivery</span></div>
        {Object.keys(p.byKind).length > 0 && <div className="mt-4 grid grid-cols-2 gap-x-6 gap-y-1.5 border-t border-white/10 pt-4 text-sm">{kinds.filter(([k]) => p.byKind[k]).map(([k, l]) => <div key={k} className="flex justify-between"><span className="text-white/60">{l}</span><span className="num font-semibold">{inr(p.byKind[k])}</span></div>)}</div>}
      </div>
      <div className="grid grid-cols-3 gap-2.5">
        {[["Pending", b.pendingPaise, "warn"], ["Payable", b.payablePaise, "go"], ["Paid out", b.paidPaise, "neutral"]].map(([l, v, t]) => (
          <div key={l as string} className="card p-3.5"><div className="text-[12px] font-semibold text-ink-3">{l as string}</div><div className={`num mt-1 text-lg font-extrabold ${t === "go" ? "text-go" : ""}`}>{inr(v as number)}</div></div>
        ))}
      </div>
      {performance && <section className="card p-4">
        <div className="mb-3 font-bold">Your performance · last 30 days</div>
        <div className="grid grid-cols-2 gap-3 text-sm">
          {[["Deliveries", performance.delivered], ["Offer acceptance", performance.acceptanceRate === null ? "—" : `${Math.round(performance.acceptanceRate * 100)}%`], ["On time", performance.onTimeRate === null ? "—" : `${Math.round(performance.onTimeRate * 100)}%`], ["Average delivery", performance.averageDeliveryMinutes === null ? "—" : `${performance.averageDeliveryMinutes} min`]].map(([label, value]) => <div key={label as string} className="rounded-xl bg-canvas p-3"><div className="text-xs text-ink-3">{label as string}</div><b className="num text-lg">{value as string | number}</b></div>)}
        </div>
      </section>}
      {incentives && <section className="card space-y-3 p-4">
        <div><div className="font-bold">Referral program</div><p className="mt-1 text-xs text-ink-3">{incentives.referralRewardEnabled ? `A referral qualifies after ${incentives.referralDeliveriesToQualify} completed deliveries.` : "Referral rewards are not currently configured by operations."}</p></div>
        <div className="flex items-center justify-between rounded-xl bg-canvas p-3"><div><div className="text-xs text-ink-3">Your referral code</div><div className="font-mono text-lg font-extrabold tracking-wider">{incentives.referralCode}</div></div><button className="btn btn-ghost btn-sm" onClick={async () => { try { await navigator.clipboard.writeText(incentives.referralCode); toast("Referral code copied"); } catch { toast("Copy not available on this device", "err"); } }}>Copy</button></div>
        <div className="text-xs text-ink-3">{incentives.referralRewardEnabled ? `Configured reward: ${inr(incentives.referralRewardPaise)} after ${incentives.referralDeliveriesToQualify} completed deliveries.` : "No referral reward amount is active."} · {incentives.rewardsEarned} campaign/referral ledger credits</div>
        {incentives.referrals.map((r: any) => <div key={r.id} className="flex items-center justify-between rounded-xl bg-canvas px-3 py-2 text-xs"><span>Referral · {ago(r.createdAt)}</span><Badge tone={r.status === "REWARDED" ? "go" : "neutral"}>{r.status === "REWARDED" ? "Qualified" : "In progress"}</Badge></div>)}
        {incentives.campaigns.map((c: any) => <div key={c.id} className="rounded-xl border border-line p-3"><div className="flex justify-between gap-2"><b>{c.name}</b><span className="num font-semibold">{inr(c.rewardPaise)}</span></div><p className="mt-1 text-xs text-ink-3">{c.description}</p><div className="mt-2 text-xs">{Math.min(c.delivered, c.target)}/{c.target} deliveries {c.completed ? "· reward recorded in earnings" : ""}</div></div>)}
        <p className="text-[11px] text-ink-3">{incentives.note}</p>
      </section>}
      {cash && cash.duePaise > 0 && <div className="card border border-warn/20 bg-warn-50 p-4">
        <div className="font-bold text-warn">COD cash to hand over</div>
        <div className="num mt-1 text-2xl font-extrabold text-warn">{inr(cash.duePaise)}</div>
        <p className="mt-1 text-sm text-ink-2">Cash collected across {cash.codDeliveries} COD deliveries. Ask Savour operations to record your cash handover; this is separate from your delivery earnings.</p>
      </div>}
      <div className="card p-4">
        <div className="flex items-center justify-between gap-3">
          <div><div className="font-bold">{open ? "Payout in progress" : "Cash out"}</div><div className="text-sm text-ink-3">{open ? `${inr(open.amountPaise)} · ${human(open.status)}` : b.payablePaise > 0 ? `${inr(b.payablePaise)} ready to withdraw` : "Nothing payable yet"}</div></div>
          <button className="btn btn-primary btn-sm" disabled={busy || !!open || b.payablePaise <= 0} onClick={request}>{busy ? <Spinner size={16} /> : "Request payout"}</button>
        </div>
        <p className="mt-2 text-[12px] text-ink-3">Payouts are reviewed by Savour and shown as “Paid” only after the bank transfer is confirmed.</p>
      </div>
      <div className="flex rounded-2xl bg-line/60 p-1">{(["ledger", "payouts"] as const).map((k) => <button key={k} onClick={() => setView(k)} className={`flex-1 rounded-xl py-2.5 text-sm font-bold ${view === k ? "bg-white shadow-sm" : "text-ink-3"}`}>{k === "ledger" ? "Earnings" : "Payout history"}</button>)}</div>
      {view === "ledger" ? (
        <div className="card divide-y divide-line">
          {ledger.length === 0 && <Empty icon="wallet" title="No earnings yet" body="Completed deliveries appear here." />}
          {ledger.map((l) => (
            <div key={l.id} className="flex items-center justify-between gap-3 p-4">
              <div className="min-w-0"><div className="truncate font-semibold">{l.description}</div><div className="text-[12px] text-ink-3">{human(l.kind)} · {ago(l.createdAt)}{l.pending ? " · pending" : ""}</div></div>
              <div className={`num shrink-0 font-extrabold ${l.amountPaise < 0 ? "text-ink-2" : "text-go"}`}>{l.amountPaise > 0 ? "+" : ""}{inr(l.amountPaise)}</div>
            </div>
          ))}
        </div>
      ) : (
        <div className="card divide-y divide-line">
          {payouts.length === 0 && <Empty icon="wallet" title="No payouts yet" />}
          {payouts.map((x) => (
            <div key={x.id} className="p-4"><div className="flex items-center justify-between"><div className="num font-extrabold">{inr(x.amountPaise)}</div><Badge tone={statusTone(x.status)} dot>{human(x.status)}</Badge></div>
              <div className="mt-1 text-[12px] text-ink-3">{ago(x.createdAt)}{x.payoutRef ? ` · Ref ${x.payoutRef}` : ""}{x.failureReason ? ` · ${x.failureReason}` : ""}</div></div>
          ))}
        </div>
      )}
    </div>
  );
}

/* ───────────────────────── Help & support ───────────────────────── */
export function HelpTab({ toast, activeTask, fix }: { toast: Toast; activeTask?: { id: string; orderRef: string }; fix?: { lat: number; lng: number; accuracy?: number; recordedAt?: string } | null }) {
  const [cfg, setCfg] = useState<any>(null);
  const [tickets, setTickets] = useState<any[]>([]);
  const [benefits, setBenefits] = useState<any[]>([]);
  const [open, setOpen] = useState(false);
  const [detail, setDetail] = useState<any>(null);
  const [form, setForm] = useState({ category: "DELIVERY_ISSUE", subject: "", body: "" });
  const [reply, setReply] = useState("");
  const [busy, setBusy] = useState(false);
  const [benefitBusy, setBenefitBusy] = useState<string | null>(null);
  const [sosBusy, setSosBusy] = useState(false);
  const ticketKey = useRef<string | null>(null);
  const replyKey = useRef<string | null>(null);
  const load = useCallback(async () => { try { const [c, t, b] = await Promise.all([riderApi<any>("config"), riderApi<any[]>("support/tickets"), riderApi<any[]>("benefits")]); setCfg(c); setTickets(t); setBenefits(b); } catch { /* offline */ } }, []);
  useEffect(() => { void load(); }, [load]);
  async function create() {
    setBusy(true);
    if (!ticketKey.current) ticketKey.current = crypto.randomUUID();
    try { await riderApi("support/tickets", { method: "POST", body: { ...form, ...(activeTask ? { taskId: activeTask.id } : {}) }, headers: { "Idempotency-Key": ticketKey.current }, retries: 0 }); ticketKey.current = null; setOpen(false); setForm({ ...form, subject: "", body: "" }); toast("Ticket created"); await load(); } catch (e) { toast(e instanceof ApiFail ? e.message : "Failed", "err"); } finally { setBusy(false); }
  }
  async function requestBenefit(id: string) {
    setBenefitBusy(id);
    try { await riderApi(`benefits/${id}/request`, { method: "POST", body: { note: "Please contact me with eligibility and enrollment details." } }); toast("Request sent"); await load(); }
    catch (e) { toast(e instanceof ApiFail ? e.message : "Failed", "err"); }
    finally { setBenefitBusy(null); }
  }
  async function view(id: string) { try { setDetail(await riderApi<any>(`support/tickets/${id}`)); } catch (e) { toast(e instanceof ApiFail ? e.message : "Failed", "err"); } }
  async function send() {
    if (!reply.trim()) return;
    if (!replyKey.current) replyKey.current = crypto.randomUUID();
    try { await riderApi(`support/tickets/${detail.ticket.id}/messages`, { method: "POST", body: { body: reply }, headers: { "Idempotency-Key": replyKey.current }, retries: 0 }); replyKey.current = null; setReply(""); await view(detail.ticket.id); } catch (e) { toast(e instanceof ApiFail ? e.message : "Failed", "err"); }
  }
  async function sendSos() {
    setSosBusy(true);
    try {
      await riderApi("safety/sos", {
        method: "POST",
        body: { ...(fix ? { location: { lat: fix.lat, lng: fix.lng, accuracyM: fix.accuracy, recordedAt: fix.recordedAt } } : {}) },
        headers: { "Idempotency-Key": crypto.randomUUID() },
        retries: 0,
      });
      toast("SOS sent to Savour operations. This does not contact emergency services.");
    } catch (e) { toast(e instanceof ApiFail ? e.message : "SOS could not be sent", "err"); }
    finally { setSosBusy(false); }
  }
  const em = cfg?.emergency;
  return (
    <div className="space-y-4 pb-6">
      <h2 className="text-2xl font-extrabold tracking-tight">Help &amp; safety</h2>
      <div className="rounded-3xl border border-bad/20 bg-bad-50 p-5">
        <div className="mb-3 flex items-center gap-2 font-bold text-bad"><Icon name="alert" size={20} />Emergency</div>
        <p className="mb-3 text-xs text-bad/80">For immediate danger, call local emergency services first. In-app support tickets are reviewed by the Savour operations team; this app does not promise 24/7 staffed response.</p>
        <div className="grid grid-cols-2 gap-2.5">
          {[["Emergency", em?.nationalEmergency], ["Ambulance", em?.ambulance], ["Police", em?.police], ["Savour Ops", em?.opsSupportPhone]].filter(([, v]) => v).map(([l, v]) => <a key={l as string} href={`tel:${v}`} className="btn btn-sm bg-white text-bad"><Icon name="phone" size={16} />{l as string} {v as string}</a>)}
        </div>
        {!em?.opsSupportPhone && <p className="mt-3 text-[12px] text-bad/80">Operations phone is not configured yet — use the ticket below for urgent help.</p>}
        <button className="btn btn-danger mt-3 w-full" disabled={sosBusy} onClick={sendSos}>{sosBusy ? <Spinner size={16} /> : <><Icon name="alert" size={17} />Send SOS to Savour operations</>}</button>
        <p className="mt-2 text-[11px] text-bad/80">This sends an operations alert with your recent location and active delivery, if available. It does not call emergency services or guarantee an immediate response.</p>
      </div>
      {activeTask && <div className="card flex items-center justify-between gap-3 p-4"><div><div className="font-bold">Need help with this delivery?</div><div className="text-sm text-ink-3">Order {activeTask.orderRef} will be attached to your support ticket.</div></div><button className="btn btn-primary btn-sm" onClick={() => { setForm({ category: "DELIVERY_ISSUE", subject: `Help with ${activeTask.orderRef}`, body: "" }); setOpen(true); }}>Get help</button></div>}
      <button className="btn btn-primary w-full" onClick={() => setOpen(true)}><Icon name="plus" size={18} />New support ticket</button>
      <div className="card divide-y divide-line">
        {tickets.length === 0 && <Empty icon="help" title="No tickets" body="Report delivery, payment, GPS, account or safety issues." />}
        {tickets.map((t) => <button key={t.id} onClick={() => view(t.id)} className="flex w-full items-center justify-between gap-3 p-4 text-left"><div className="min-w-0"><div className="truncate font-semibold">{t.subject}</div><div className="text-[12px] text-ink-3">{human(t.category)} · {ago(t.updatedAt)}</div></div><Badge tone={statusTone(t.status)}>{human(t.status)}</Badge></button>)}
      </div>
      {benefits.length > 0 && <section className="space-y-3"><h3 className="text-lg font-extrabold">Rider benefits</h3>{benefits.map((b) => {
        const activeRequest = b.enrollment && ["REQUESTED", "CONTACTED", "ENROLLED"].includes(b.enrollment.status);
        return <div key={b.id} className="card p-4"><div className="flex items-start justify-between gap-3"><div><div className="font-bold">{b.name}</div><div className="text-xs text-ink-3">{human(b.kind)}{b.providerName ? ` · ${b.providerName}` : ""}</div></div><Badge tone={b.status === "ACTIVE" ? "go" : "warn"}>{human(b.enrollment?.status ?? b.status)}</Badge></div><p className="mt-2 text-sm">{b.description}</p><p className="mt-1 text-xs text-ink-3">Eligibility: {b.eligibility}</p>{b.enrollment?.adminNote && <p className="mt-2 rounded-xl bg-canvas p-3 text-sm">{b.enrollment.adminNote}</p>}{b.contactUrl && <a className="mt-2 inline-block text-sm font-semibold text-brand-600" href={b.contactUrl} target="_blank" rel="noreferrer">Partner information</a>}{!activeRequest && b.status === "ACTIVE" && <button className="btn btn-ghost btn-sm mt-3" disabled={benefitBusy === b.id} onClick={() => requestBenefit(b.id)}>{benefitBusy === b.id ? <Spinner size={16} /> : "Request enrollment information"}</button>}</div>;
      })}</section>}
      <Sheet open={open} onClose={() => setOpen(false)} title="New ticket" tall>
        <div className="space-y-3">
          <Field label="Category"><select className="input" value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>{(cfg?.categories ?? []).map((c: string) => <option key={c} value={c}>{human(c)}</option>)}</select></Field>
          <Field label="Subject"><input className="input" value={form.subject} onChange={(e) => setForm({ ...form, subject: e.target.value })} /></Field>
          <Field label="Describe the issue"><textarea className="input py-3" rows={4} value={form.body} onChange={(e) => setForm({ ...form, body: e.target.value })} /></Field>
          <button className="btn btn-brand w-full" disabled={busy || form.subject.length < 3 || form.body.length < 3} onClick={create}>{busy ? <Spinner /> : "Submit"}</button>
        </div>
      </Sheet>
      <Sheet open={!!detail} onClose={() => setDetail(null)} title={detail?.ticket.subject} tall>
        <div className="mb-3 flex gap-2"><Badge tone={statusTone(detail?.ticket.status ?? "")}>{human(detail?.ticket.status ?? "")}</Badge><Badge>{human(detail?.ticket.category ?? "")}</Badge></div>
        <div className="space-y-2">{detail?.messages.map((m: any) => <div key={m.id} className={`max-w-[88%] rounded-2xl p-3 text-[14px] ${m.authorType === "RIDER" ? "ml-auto bg-ink text-white" : "bg-canvas"}`}>{m.body}<div className="mt-1 text-[11px] opacity-60">{m.authorType === "RIDER" ? "You" : "Savour support"} · {ago(m.createdAt)}</div></div>)}</div>
        {detail?.ticket.status !== "CLOSED" && <div className="mt-4 flex gap-2"><input className="input" placeholder="Reply…" value={reply} onChange={(e) => setReply(e.target.value)} /><button className="btn btn-primary" onClick={send}>Send</button></div>}
        {detail?.ticket.status === "RESOLVED" && <button className="btn btn-go mt-3 w-full" onClick={async () => { try { await riderApi(`support/tickets/${detail.ticket.id}/close`, { method: "POST", body: {}, retries: 0 }); toast("Ticket closed"); setDetail(null); await load(); } catch (e) { toast(e instanceof ApiFail ? e.message : "Failed", "err"); } }}>Confirm resolved &amp; close</button>}
      </Sheet>
    </div>
  );
}

/* ───────────────────────── Profile / settings ───────────────────────── */
export function ProfileTab({ rider, gps, pending, online, streamOn, onLogout, toast }: { rider: any; gps: string; pending: number; online: boolean; streamOn: boolean; onLogout: () => void; toast: Toast }) {
  const [sessions, setSessions] = useState<any[] | null>(null);
  const [notes, setNotes] = useState<any[] | null>(null);
  const [vehicleChanges, setVehicleChanges] = useState<any[]>([]);
  const [vehicleType, setVehicleType] = useState(rider.vehicleType ?? "SCOOTER");
  const [vehicleRegistration, setVehicleRegistration] = useState(rider.vehicleRegistration ?? "");
  const [vehicleBusy, setVehicleBusy] = useState(false);
  const [vehicleDocs, setVehicleDocs] = useState<any[]>([]);
  useEffect(() => { void riderApi<any[]>("profile/vehicle-changes").then(setVehicleChanges).catch(() => undefined); }, []);
  const pendingVehicle = vehicleChanges.find((x) => x.status === "PENDING");
  async function requestVehicleChange() {
    setVehicleBusy(true);
    try {
      await riderApi("profile/vehicle-changes", { method: "POST", body: { vehicleType, ...(vehicleType === "BICYCLE" ? {} : { vehicleRegistration }) }, retries: 0 });
      toast("Vehicle change submitted. Current details remain active until operations review.");
      setVehicleChanges(await riderApi<any[]>("profile/vehicle-changes"));
    } catch (e) { toast(e instanceof ApiFail ? e.message : "Could not submit vehicle change", "err"); }
    finally { setVehicleBusy(false); }
  }
  async function uploadVehicleDoc(kind: string, file?: File) {
    if (!file) return;
    setVehicleBusy(true);
    try {
      const form = new FormData(); form.append("kind", kind); form.append("file", file);
      const result = await riderApi<any>("documents", { method: "POST", form, retries: 0 });
      setVehicleDocs((items) => [...items.filter((x) => x.kind !== kind), result]);
      toast(`${human(kind)} uploaded for review`);
    } catch (e) { toast(e instanceof ApiFail ? e.message : "Upload failed", "err"); }
    finally { setVehicleBusy(false); }
  }
  async function loadSessions() { setSessions(await riderApi<any[]>("sessions")); }
  async function loadNotes() { setNotes(await riderApi<any[]>("notifications")); void riderApi("notifications/read", { method: "POST", body: {} }); }
  return (
    <div className="space-y-4 pb-6">
      <div className="card flex items-center gap-4 p-5">
        <div className="grid h-16 w-16 place-items-center rounded-2xl bg-ink text-2xl font-extrabold text-white">{(rider.fullName ?? "R")[0]}</div>
        <div className="min-w-0 flex-1"><div className="truncate text-xl font-extrabold">{rider.fullName}</div><div className="text-sm text-ink-3">{rider.phone}</div><div className="mt-1.5"><Badge tone="go" dot>Verified partner</Badge></div></div>
      </div>
      <div className="card divide-y divide-line">
        {[["Vehicle", `${human(rider.vehicleType ?? "")} ${rider.vehicleRegistration ?? ""}`], ["Service area", rider.serviceArea ? `${rider.serviceArea.name}` : "—"], ["Payout account", rider.bank ? `${rider.bank.holder} · •••• ${rider.bank.last4}` : "—"], ["Emergency contact", rider.emergencyName ?? "—"]].map(([a, b]) => <div key={a} className="flex justify-between gap-4 p-4"><span className="text-ink-3">{a}</span><span className="text-right font-semibold">{b}</span></div>)}
      </div>
      <section className="card space-y-3 p-4">
        <div><div className="font-bold">Vehicle change request</div><p className="text-xs text-ink-3">Your current approved vehicle stays active until operations approves this request. Motor vehicles require new, reviewed driving licence and registration documents.</p></div>
        {pendingVehicle ? <div className="rounded-xl bg-warn-50 p-3 text-sm"><b>Under review</b><div>{human(pendingVehicle.vehicleType)} {pendingVehicle.vehicleRegistration ?? ""}</div></div> : <>
          <Field label="Vehicle type"><select className="input" value={vehicleType} onChange={(e) => setVehicleType(e.target.value)}>{[["BICYCLE", "Bicycle"], ["SCOOTER", "Scooter"], ["BIKE", "Motorcycle"], ["EV_SCOOTER", "Electric scooter"]].map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></Field>
          {vehicleType !== "BICYCLE" && <>
            <Field label="Registration"><input className="input uppercase" value={vehicleRegistration} onChange={(e) => setVehicleRegistration(e.target.value.toUpperCase())} placeholder="GJ16AB1234" /></Field>
            <div className="grid grid-cols-2 gap-2">{[["DRIVING_LICENSE", "Driving licence"], ["VEHICLE_RC", "Vehicle registration (RC)"]].map(([kind, label]) => <label key={kind} className="btn btn-ghost btn-sm cursor-pointer">{label}<input className="sr-only" type="file" accept="image/*,application/pdf" disabled={vehicleBusy} onChange={(e) => { void uploadVehicleDoc(kind, e.target.files?.[0]); e.currentTarget.value = ""; }} /></label>)}</div>
          </>}
          {vehicleDocs.map((d) => <div key={d.id} className="text-xs text-ink-3">{human(d.kind)} · {human(d.status)}</div>)}
          <button className="btn btn-primary w-full" disabled={vehicleBusy || (vehicleType !== "BICYCLE" && !vehicleRegistration.trim())} onClick={requestVehicleChange}>{vehicleBusy ? <Spinner size={16} /> : "Submit for operations review"}</button>
        </>}
        {vehicleChanges.filter((x) => x.status !== "PENDING").slice(0, 3).map((x) => <div key={x.id} className="rounded-xl bg-canvas p-3 text-xs"><b>{human(x.status)}</b> · {human(x.vehicleType)} {x.vehicleRegistration ?? ""}{x.reason && <div className="mt-1 text-ink-3">{x.reason}</div>}</div>)}
      </section>
      <div className="card p-4">
        <div className="mb-3 flex items-center gap-2 font-bold"><Icon name="gps" size={18} />Tracking transparency</div>
        <div className="space-y-2 text-sm">
          <div className="flex justify-between"><span className="text-ink-3">Location sharing</span><Badge tone={gps === "ok" ? "go" : gps === "off" ? "neutral" : "warn"} dot>{gps === "off" ? "Off (you're offline)" : gps === "ok" ? "Active" : gps}</Badge></div>
          <div className="flex justify-between"><span className="text-ink-3">Network</span><Badge tone={online ? "go" : "bad"} dot>{online ? "Connected" : "Offline"}</Badge></div>
          <div className="flex justify-between"><span className="text-ink-3">Live updates</span><Badge tone={streamOn ? "go" : "warn"} dot>{streamOn ? "Realtime" : "Polling fallback"}</Badge></div>
          <div className="flex justify-between"><span className="text-ink-3">Unsent location points</span><span className="num font-semibold">{pending}</span></div>
        </div>
        <p className="mt-3 text-[12px] leading-relaxed text-ink-3">Location is collected only while you are online or on a delivery, and stops the moment you go offline. History is deleted after 7 days. Keep this app open on screen for best accuracy.</p>
      </div>
      <button className="btn btn-ghost w-full" onClick={loadNotes}><Icon name="bell" size={18} />Notifications</button>
      <button className="btn btn-ghost w-full" onClick={loadSessions}><Icon name="shield" size={18} />Devices &amp; sessions</button>
      <button className="btn btn-danger w-full" onClick={onLogout}><Icon name="logout" size={18} />Sign out</button>
      <Sheet open={!!notes} onClose={() => setNotes(null)} title="Notifications" tall>
        {notes?.length === 0 && <Empty icon="bell" title="You're all caught up" />}
        <div className="divide-y divide-line">{notes?.map((n) => <div key={n.id} className="py-3"><div className="flex items-center justify-between"><span className="font-semibold">{n.title}</span><span className="text-[12px] text-ink-3">{ago(n.createdAt)}</span></div><div className="text-sm text-ink-2">{n.body}</div></div>)}</div>
      </Sheet>
      <Sheet open={!!sessions} onClose={() => setSessions(null)} title="Signed-in devices" tall>
        <div className="space-y-2">{sessions?.map((s) => <div key={s.id} className="flex items-center justify-between gap-2 rounded-2xl border border-line p-3"><div className="min-w-0"><div className="truncate font-semibold">{s.device ?? "Unknown device"}{s.current && " (this device)"}</div><div className="text-[12px] text-ink-3">Active {ago(s.lastSeenAt)}</div></div>{!s.current && <button className="btn btn-danger btn-sm" onClick={async () => { await riderApi(`sessions/${s.id}`, { method: "DELETE" }); toast("Signed out that device"); await loadSessions(); }}>Revoke</button>}</div>)}</div>
      </Sheet>
    </div>
  );
}
