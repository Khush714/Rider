"use client";
/* eslint-disable @typescript-eslint/no-explicit-any */
import { useCallback, useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { ApiFail, ago, inr, riderApi, riderToken } from "@/lib/client-api";
import { Badge, Icon, Logo, Sheet, Spinner, useToast } from "@/components/ui";
import { currentFix, useNativeRider, useNetwork, useRiderStream, useTracking } from "./hooks";
import { Onboarding, StatusScreen } from "./Onboarding";
import { ActiveDelivery, OfferScreen } from "./Delivery";
import { EarningsTab, HelpTab, ProfileTab } from "./Tabs";

const MapView = dynamic(() => import("@/components/MapView"), { ssr: false, loading: () => <div className="h-[180px] animate-pulse rounded-2xl bg-line" /> });

type Phase = "splash" | "login" | "otp" | "app";

function AuthScreens({ phase, setPhase, onSignedIn }: { phase: "login" | "otp"; setPhase: (p: Phase) => void; onSignedIn: () => void }) {
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [referralCode, setReferralCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [dev, setDev] = useState<string | null>(null);
  const [wait, setWait] = useState(0);
  const requestInFlight = useRef(false);
  const verifyInFlight = useRef(false);
  useEffect(() => { if (wait <= 0) return; const t = setTimeout(() => setWait(wait - 1), 1000); return () => clearTimeout(t); }, [wait]);

  async function request() {
    if (requestInFlight.current) return;
    requestInFlight.current = true;
    setBusy(true); setErr("");
    try { const r = await riderApi<any>("auth/request-otp", { method: "POST", body: { phone } }); setDev(r.devCode ?? null); setCode(""); setPhase("otp"); setWait(30); }
    catch (e) {
      if (e instanceof ApiFail) {
        if (e.status === 429 && e.retryAfterSec) setWait(e.retryAfterSec);
        setErr(e.message);
      } else setErr("Failed");
    } finally { requestInFlight.current = false; setBusy(false); }
  }
  async function verify(c = code) {
    if (verifyInFlight.current) return;
    verifyInFlight.current = true;
    setBusy(true); setErr("");
    try {
      const r = await riderApi<any>("auth/verify-otp", { method: "POST", body: { phone, code: c, deviceLabel: navigator.userAgent.slice(0, 70), ...(referralCode.trim() ? { referralCode: referralCode.trim().toUpperCase() } : {}) } });
      riderToken.set(r.token); onSignedIn();
    } catch (e) { setErr(e instanceof ApiFail ? e.message : "Failed"); } finally { verifyInFlight.current = false; setBusy(false); }
  }
  return (
    <div className="mx-auto flex min-h-dvh max-w-md flex-col px-6 pb-10 pt-8">
      <Logo />
      <div className="mt-14 flex-1">
        {phase === "login" ? (<>
          <h1 className="text-[40px] font-extrabold leading-[1.05] tracking-tight">Ride with<br />Savour.</h1>
          <p className="mt-3 text-[16px] text-ink-2">Earn on your schedule delivering food across Bharuch.</p>
          <div className="mt-10">
            <label className="label">Mobile number</label>
            <div className="flex gap-2"><div className="input flex w-[76px] items-center justify-center font-semibold">+91</div>
              <input className="input num text-xl font-semibold tracking-wide" inputMode="numeric" autoComplete="tel-national" maxLength={10} placeholder="98765 43210" value={phone} onChange={(e) => setPhone(e.target.value.replace(/\D/g, ""))} autoFocus /></div>
            <label className="label mt-4">Referral code <span className="font-normal text-ink-3">(optional)</span></label>
            <input className="input uppercase" maxLength={24} autoComplete="off" placeholder="Enter rider code" value={referralCode} onChange={(e) => setReferralCode(e.target.value.toUpperCase())} />
            {err && <div className="mt-3 rounded-2xl bg-bad-50 p-3 text-sm font-medium text-bad">{err}</div>}
            <button className="btn btn-brand mt-5 w-full" disabled={busy || phone.length !== 10 || wait > 0} onClick={request}>{busy ? <Spinner /> : wait > 0 ? `Try again in ${wait}s` : "Get OTP"}</button>
            <p className="mt-4 text-center text-[12px] text-ink-3">We&apos;ll text you a 6-digit code. Standard SMS rates may apply.</p>
          </div>
        </>) : (<>
          <button className="mb-6 flex items-center gap-1 text-sm font-semibold text-ink-3" onClick={() => { setPhase("login"); setCode(""); setErr(""); }}><Icon name="back" size={16} />Change number</button>
          <h1 className="text-[32px] font-extrabold tracking-tight">Enter the code</h1>
          <p className="mt-2 text-ink-2">Sent to +91 {phone}</p>
          <input className="input num mt-8 text-center text-4xl font-extrabold tracking-[0.35em]" style={{ minHeight: 76 }} inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} autoFocus onChange={(e) => { const v = e.target.value.replace(/\D/g, ""); setCode(v); if (v.length === 6) void verify(v); }} placeholder="······" />
          {dev && <button className="mt-3 w-full rounded-2xl border border-dashed border-warn/40 bg-warn-50 p-3 text-sm font-medium text-warn" onClick={() => { setCode(dev); void verify(dev); }}>Development mode — SMS provider not configured.<br />Tap to use code <b className="num">{dev}</b></button>}
          {err && <div className="mt-3 rounded-2xl bg-bad-50 p-3 text-sm font-medium text-bad">{err}</div>}
          <button className="btn btn-brand mt-5 w-full" disabled={busy || code.length !== 6} onClick={() => verify()}>{busy ? <Spinner /> : "Verify & continue"}</button>
          <button className="btn mt-2 w-full text-ink-2" disabled={wait > 0 || busy} onClick={request}>{wait > 0 ? `Resend in ${wait}s` : "Resend code"}</button>
        </>)}
      </div>
    </div>
  );
}

function StatusChip({ icon, label, tone }: { icon: string; label: string; tone: "go" | "warn" | "bad" | "neutral" }) {
  return <Badge tone={tone}><Icon name={icon} size={13} stroke={2.4} />{label}</Badge>;
}

export default function RiderApp() {
  const [phase, setPhase] = useState<Phase>("splash");
  const [home, setHome] = useState<any>(null);
  const [tab, setTab] = useState<"home" | "earnings" | "help" | "profile">("home");
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [disclosure, setDisclosure] = useState(false);
  const [offlineBanner, setOfflineBanner] = useState(false);
  const [token, setToken] = useState<string | null>(null);
  const [mapTheme, setMapTheme] = useState<"light" | "dark">(() => {
    try { return (localStorage.getItem("savour_map_theme") as "light" | "dark") ?? "light"; } catch { return "light"; }
  });
  const { toast, node } = useToast();
  const online = useNetwork();
  const seenOffer = useRef<string | null>(null);

  const refresh = useCallback(async () => {
    try { const h = await riderApi<any>("home", { retries: 1 }); setHome(h); setOfflineBanner(false); setPhase((p) => (p === "splash" || p === "login" || p === "otp" ? "app" : p)); }
    catch (e) { if (e instanceof ApiFail && e.code === "NETWORK") setOfflineBanner(true); else if (e instanceof ApiFail && e.status !== 401) toast(e.message, "err"); }
  }, [toast]);

  // boot
  useEffect(() => {
    setToken(riderToken.get());
    if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => undefined);
    const min = new Promise((r) => setTimeout(r, 900));
    (async () => {
      // Keep the splash-to-login fallback from stomping on a user who has
      // already moved to the OTP screen during the minimum splash delay.
      if (!riderToken.get()) { await min; setPhase((p) => (p === "splash" ? "login" : p)); return; }
      await Promise.all([refresh(), min]);
      setToken(riderToken.get());
      setPhase((p) => (p === "splash" ? (riderToken.get() ? "app" : "login") : p));
    })();
    const out = () => { setToken(null); setHome(null); setPhase("login"); };
    window.addEventListener("savour:signed-out", out);
    return () => window.removeEventListener("savour:signed-out", out);
  }, [refresh]);

  const status: string = home?.availability?.status ?? "OFFLINE";
  const active = home?.current?.active;
  const offer = home?.current?.offer;
  const cfg = home?.config;
  const approved = home?.rider?.onboardingStatus === "APPROVED";

  const nativeRider = useNativeRider({ enabled: approved && status !== "OFFLINE" && !!token, active: !!active, activeSec: cfg?.trackingIntervalActiveSec ?? 10, idleSec: cfg?.trackingIntervalIdleSec ?? 30, token });
  const webTracking = useTracking({ enabled: approved && status !== "OFFLINE" && !nativeRider.native, active: !!active, activeSec: cfg?.trackingIntervalActiveSec ?? 10, idleSec: cfg?.trackingIntervalIdleSec ?? 30 });
  const tracking = nativeRider.native ? nativeRider : webTracking;
  const streamOn = useRiderStream(phase === "app" && approved, (n) => {
    if (n.kind !== "OFFER_NEW") toast(n.title);
    void refresh();
  });

  // Register FCM and keep the native WebView in sync with push-driven refresh events.

  // Fallback polling (no aggressive intervals; pauses when tab hidden)
  useEffect(() => {
    if (phase !== "app" || !approved) return;
    const every = streamOn ? 45000 : status === "AVAILABLE" || active ? 6000 : 20000;
    const t = setInterval(() => { if (document.visibilityState === "visible") void refresh(); }, every);
    const vis = () => document.visibilityState === "visible" && void refresh();
    document.addEventListener("visibilitychange", vis);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", vis); };
  }, [phase, approved, streamOn, status, active, refresh]);

  useEffect(() => { if (offer && seenOffer.current !== offer.assignmentId) { seenOffer.current = offer.assignmentId; navigator.vibrate?.([250, 120, 250]); } }, [offer]);

  async function logout() {
    try { await riderApi("auth/logout", { method: "POST", body: {}, retries: 0 }); } catch { /* ignore */ }
    riderToken.clear(); localStorage.removeItem("savour_loc_buf"); setToken(null); setHome(null); setPhase("login");
  }

  async function setStatus(to: string) {
    setBusy(true);
    try {
      let location: any;
      if (to === "AVAILABLE") { const f = await currentFix(); location = { lat: f.lat, lng: f.lng, accuracy: Math.round(f.accuracy), recordedAt: f.recordedAt }; }
      const r = await riderApi<any>("availability", { method: "POST", body: { status: to, location }, retries: 0 });
      if (r.pendingOffline) toast("You'll go offline after this delivery");
      await refresh();
    } catch (e) { toast(e instanceof ApiFail ? e.message : "Failed", "err"); } finally { setBusy(false); }
  }
  function goOnline() { if (!localStorage.getItem("savour_gps_ok")) setDisclosure(true); else void setStatus("AVAILABLE"); }

  if (phase === "splash") return <div className="grid min-h-dvh place-items-center bg-ink"><div className="text-center"><div className="mx-auto mb-5 w-fit"><Logo size={64} light /></div><div className="mx-auto mt-6 w-fit text-white/50"><Spinner size={22} /></div></div></div>;
  if (phase === "login" || phase === "otp") return <AuthScreens phase={phase} setPhase={setPhase} onSignedIn={() => { setToken(riderToken.get()); setPhase("app"); void refresh(); }} />;
  if (!home) return <div className="grid min-h-dvh place-items-center"><div className="text-center text-ink-3">{offlineBanner ? <><Icon name="wifi" size={32} /><div className="mt-3 font-semibold">No connection</div><button className="btn btn-primary mt-4" onClick={refresh}>Retry</button></> : <Spinner size={28} />}</div></div>;

  const rider = home.rider;
  if (rider.onboardingStatus === "REGISTRATION_INCOMPLETE" || (rider.onboardingStatus === "REJECTED" && editing)) return <>{node}<Onboarding rider={rider} refresh={refresh} onLogout={logout} toast={toast} /></>;
  if (!approved) return <StatusScreen rider={rider} onLogout={logout} onEdit={() => setEditing(true)} />;

  const gpsTone = tracking.gps === "ok" ? "go" : tracking.gps === "off" ? "neutral" : "warn";
  const isActiveStatus = ["ASSIGNED", "ARRIVING_AT_RESTAURANT", "AT_RESTAURANT", "PICKUP_CONFIRMED", "DELIVERING"].includes(status);
  const today = home.stats.today;

  return (
    <div className="mx-auto flex min-h-dvh max-w-md flex-col bg-canvas">
      {node}
      {offer && !active && <OfferScreen key={offer.assignmentId} offer={offer} fix={tracking.fix} tileUrl={cfg?.tileUrl} refresh={refresh} toast={toast} />}
      <header className="sticky top-0 z-30 flex items-center justify-between bg-canvas/90 px-5 pb-3 pt-5 backdrop-blur">
        <Logo size={28} />
        <button onClick={() => setTab("profile")} className="relative grid h-11 w-11 place-items-center rounded-full bg-white shadow-[var(--shadow-card)]" aria-label="Notifications"><Icon name="bell" size={20} />{home.unread > 0 && <span className="absolute right-2 top-2 h-2.5 w-2.5 rounded-full bg-brand ring-2 ring-white" />}</button>
      </header>
      {(!online || offlineBanner) && <div className="mx-5 mb-2 flex items-center gap-2 rounded-2xl bg-bad-50 p-3 text-sm font-semibold text-bad"><Icon name="wifi" size={18} />No internet. Showing last known state — actions need a connection.</div>}

      <main className="scroll-y flex-1 px-5 pb-28">
        {tab === "home" && (active ? (
          <ActiveDelivery key={active.id} task={active} fix={tracking.fix} getFix={tracking.getFix} tileUrl={cfg?.tileUrl} refresh={refresh} toast={toast} gps={tracking.gps} drift={tracking.drift} />
        ) : (
          <div className="space-y-4">
            <div className={`rounded-3xl p-5 text-white ${status === "AVAILABLE" ? "bg-go" : status === "TEMPORARILY_UNAVAILABLE" ? "bg-warn" : "bg-ink"}`}>
              <div className="flex items-start justify-between">
                <div>
                  <div className="text-sm font-semibold text-white/70">Hi {(rider.fullName ?? "").split(" ")[0]}</div>
                  <div className="mt-1 text-[28px] font-extrabold leading-tight tracking-tight">{status === "AVAILABLE" ? "You're online" : status === "TEMPORARILY_UNAVAILABLE" ? "On a break" : "You're offline"}</div>
                  <div className="mt-1 text-sm text-white/80">{status === "AVAILABLE" ? "Looking for orders near you…" : status === "TEMPORARILY_UNAVAILABLE" ? "You won't receive offers" : "Go online to start earning"}</div>
                </div>
                {status === "AVAILABLE" && <span className="relative mt-2 flex h-3 w-3"><span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-white opacity-60" /><span className="relative inline-flex h-3 w-3 rounded-full bg-white" /></span>}
              </div>
              <div className="mt-5 grid gap-2.5">
                {status === "OFFLINE" && <button className="btn w-full bg-white text-ink" disabled={busy} onClick={goOnline}>{busy ? <Spinner /> : <><Icon name="bolt" size={18} />Go online</>}</button>}
                {status === "AVAILABLE" && <div className="grid grid-cols-2 gap-2.5"><button className="btn bg-white/15 text-white" disabled={busy} onClick={() => setStatus("TEMPORARILY_UNAVAILABLE")}>Take a break</button><button className="btn bg-white text-ink" disabled={busy} onClick={() => setStatus("OFFLINE")}>{busy ? <Spinner /> : "Go offline"}</button></div>}
                {status === "TEMPORARILY_UNAVAILABLE" && <div className="grid grid-cols-2 gap-2.5"><button className="btn bg-white text-ink" disabled={busy} onClick={() => setStatus("AVAILABLE")}>Resume</button><button className="btn bg-white/15 text-white" disabled={busy} onClick={() => setStatus("OFFLINE")}>Go offline</button></div>}
                {isActiveStatus && <div className="rounded-2xl bg-white/15 p-3 text-sm">Finishing your delivery…</div>}
              </div>
            </div>

            <div className="flex flex-wrap gap-2">
              <StatusChip icon="gps" tone={gpsTone} label={tracking.gps === "off" ? "GPS off · not tracking" : tracking.gps === "ok" ? `GPS ±${Math.round(tracking.fix?.accuracy ?? 0)}m` : tracking.gps === "denied" ? "GPS blocked" : "Finding GPS…"} />
              <StatusChip icon="wifi" tone={online ? (streamOn ? "go" : "warn") : "bad"} label={!online ? "Offline" : streamOn ? "Live" : "Polling"} />
              {rider.serviceArea && <StatusChip icon="pin" tone="neutral" label={rider.serviceArea.name} />}
              {tracking.pending > 3 && <StatusChip icon="upload" tone="warn" label={`${tracking.pending} unsent`} />}
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="card p-4"><div className="text-[13px] font-semibold text-ink-3">Today</div><div className="num mt-1 text-[28px] font-extrabold tracking-tight">{inr(today.totalPaise)}</div><div className="text-sm text-ink-3">{today.deliveries} deliveries</div></div>
              <div className="card p-4"><div className="text-[13px] font-semibold text-ink-3">This week</div><div className="num mt-1 text-[28px] font-extrabold tracking-tight">{inr(home.stats.week.totalPaise)}</div><div className="text-sm text-ink-3">{home.stats.week.deliveries} deliveries</div></div>
            </div>

            {tracking.fix && status !== "OFFLINE" && (
              <div className="flex items-center justify-between mb-3">
                <MapView
                  markers={[{ id: "me", lat: tracking.fix.lat, lng: tracking.fix.lng, kind: "rider", heading: tracking.fix.heading, speedMps: tracking.fix.speedMps, accuracyM: tracking.fix.accuracy, staleSeconds: tracking.fix.recordedAt ? Math.max(0, Math.round((Date.now() - new Date(tracking.fix.recordedAt).getTime()) / 1000)) : undefined }]}
                  geofences={rider.serviceArea ? [{ kind: "circle", lat: rider.serviceArea.centerLat, lng: rider.serviceArea.centerLng, radiusM: rider.serviceArea.radiusM, color: "#0f9d63", label: rider.serviceArea.name }] : []}
                  height={170}
                  tileUrl={cfg?.tileUrl}
                  theme={mapTheme}
                  offline={!online}
                />
                <button
                  className="rounded-lg bg-white p-2 shadow-sm border border-line"
                  onClick={() => { const next = mapTheme === "light" ? "dark" : "light"; setMapTheme(next); try { localStorage.setItem("savour_map_theme", next); } catch { /* noop */ } }}
                  aria-label="Toggle map theme"
                >
                  {mapTheme === "light" ? <Icon name="moon" size={16} /> : <Icon name="sun" size={16} />}
                </button>
              </div>
            )}

            <div>
              <div className="mb-2 flex items-center justify-between"><h3 className="text-lg font-extrabold">Recent activity</h3></div>
              <div className="card divide-y divide-line">
                {home.recent.length === 0 && <div className="p-6 text-center text-sm text-ink-3">Your completed deliveries will appear here.</div>}
                {home.recent.map((r: any) => (
                  <div key={r.id} className="flex items-center justify-between gap-3 p-4"><div className="min-w-0"><div className="truncate font-semibold">{r.restaurantName}</div><div className="text-[12px] text-ink-3">{r.orderRef} · {ago(r.at)}</div></div>
                    <div className="text-right"><div className="num font-extrabold">{inr(r.earnedPaise)}</div>{r.status !== "DELIVERED" && <Badge tone="bad">Failed</Badge>}</div></div>
                ))}
              </div>
            </div>
          </div>
        ))}
        {tab === "earnings" && <EarningsTab toast={toast} />}
        {tab === "help" && <HelpTab toast={toast} activeTask={active ? { id: active.id, orderRef: active.orderRef } : undefined} fix={tracking.fix} />}
        {tab === "profile" && <ProfileTab rider={rider} gps={tracking.gps} pending={tracking.pending} online={online} streamOn={streamOn} onLogout={logout} toast={toast} />}
      </main>

      <nav className="fixed inset-x-0 bottom-0 z-30 mx-auto max-w-md border-t border-line bg-white/95 px-3 pb-[max(env(safe-area-inset-bottom),10px)] pt-2 backdrop-blur">
        <div className="grid grid-cols-4">
          {([["home", "home", "Home"], ["earnings", "wallet", "Earnings"], ["help", "help", "Help"], ["profile", "user", "Profile"]] as const).map(([k, i, l]) => (
            <button key={k} onClick={() => setTab(k)} className={`flex min-h-[56px] flex-col items-center justify-center gap-0.5 rounded-2xl text-[12px] font-semibold ${tab === k ? "text-ink" : "text-ink-3"}`}>
              <div className={`grid h-8 w-14 place-items-center rounded-full ${tab === k ? "bg-ink text-white" : ""}`}><Icon name={i} size={20} /></div>{l}
            </button>
          ))}
        </div>
      </nav>

      <Sheet open={disclosure} onClose={() => setDisclosure(false)} title="Before you go online">
        <div className="mb-4 grid h-14 w-14 place-items-center rounded-2xl bg-info-50 text-info"><Icon name="gps" size={28} /></div>
        <p className="text-[15px] leading-relaxed text-ink-2">Savour uses your device&apos;s GPS <b>only while you&apos;re online or on a delivery</b> to:</p>
        <ul className="mt-3 space-y-2 text-[15px] text-ink-2">{["Offer you orders near you", "Guide you to restaurants and customers", "Verify pickup and drop-off", "Show customers your live progress"].map((t) => <li key={t} className="flex gap-2"><Icon name="check" size={18} className="mt-0.5 text-go" />{t}</li>)}</ul>
        <p className="mt-3 text-[13px] text-ink-3">Tracking stops when you go offline. Location history is deleted after 7 days. Your browser will now ask for permission — choose “Allow”.</p>
        <button className="btn btn-brand mt-5 w-full" onClick={() => { localStorage.setItem("savour_gps_ok", "1"); setDisclosure(false); void setStatus("AVAILABLE"); }}>Allow &amp; go online</button>
      </Sheet>
    </div>
  );
}
