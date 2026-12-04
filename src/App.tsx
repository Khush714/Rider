import React, { useCallback, useEffect, useRef, useState } from "react";
import { Linking, Platform, SafeAreaView, ScrollView, Text, View, Switch, StatusBar, AppState } from "react-native";
import { api, ApiError, session, rupees, Rider, Offer, Delivery, Earnings } from "./api";
import { ensurePermission, ensureTracking, stopTracking, clearBuffer } from "./location";
import { sendAction, flushActions, clearQueue, QueuedError } from "./actionQueue";
import { Onboarding, ProfileScreen } from "./screens";
import { ExceptionForm, ExceptionField } from "./exceptions";
import { SupportScreen } from "./support";
import { EarningsScreen } from "./earnings";
import { Btn, Card, Field, Banner, Stat, s } from "./ui";
import { c, t } from "./theme";

const navigate = (lat: number, lng: number) => {
  const web = `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}&travelmode=driving`;
  if (Platform.OS === "web") { void Linking.openURL(web); return; }
  Linking.openURL(`google.navigation:q=${lat},${lng}&mode=d`).catch(() => Linking.openURL(web));
};
const msg = (e: unknown) => e instanceof ApiError || e instanceof QueuedError ? e.message : "Something went wrong.";

// Stable keys: a retry of the same logical action must never look like a new one.
const ACTION_NAMES: Record<string, string> = {
  arrived: "ARRIVED",
  pickup: "PICKUP_CONFIRMED",
  complete: "DELIVERED",
  "otp/resend": "OTP_RESEND",
  "not-ready": "NOT_READY",
  "customer-unavailable": "CUSTOMER_UNAVAILABLE",
  "return-to-restaurant": "RETURN_TO_RESTAURANT",
  problems: "PROBLEM_REPORTED",
  "cash-reconciliation": "CASH_RECONCILED",
};
const deliveryActionKey = (id: string, action: string) =>
  `${id}:${ACTION_NAMES[action] ?? action.toUpperCase()}`;

type Sheet = "not-ready" | "customer-unavailable" | "return" | "problem" | "cash" | null;
type ExceptionResult = {
  waitUntil?: string;
  returnRequired?: boolean;
  ticketId?: string;
  collectedPaise?: number;
  duePaise?: number;
  status?: string;
};

const EXCEPTION_SHEETS: Record<Exclude<Sheet, null>, {
  title: string;
  description: string;
  fields: ExceptionField[];
  submitLabel: string;
}> = {
  "not-ready": {
    title: "Order not ready",
    description: "Tell the restaurant and start a wait timer. Pickup is not confirmed.",
    fields: [
      { key: "reason", label: "Reason", options: ["Not prepared", "POS delayed", "Rider shortage", "Other"] },
      { key: "note", label: "Note (optional)", placeholder: "What did the restaurant say?" },
    ],
    submitLabel: "Report & start timer",
  },
  "customer-unavailable": {
    title: "Customer unavailable",
    description: "No answer, wrong location or refused OTP. The order will need a return.",
    fields: [
      { key: "reason", label: "Reason", options: ["No answer", "Wrong location", "Refused OTP", "Other"] },
      { key: "note", label: "Note (optional)", placeholder: "Add proof details" },
    ],
    submitLabel: "Mark unavailable",
  },
  return: {
    title: "Return to restaurant",
    description: "Record the return and cash disposition before leaving the customer.",
    fields: [
      { key: "reason", label: "Reason", options: ["Customer unavailable", "Order refused", "Address issue", "Other"] },
      { key: "cod", label: "Cash disposition", options: ["HELD", "NOT_COLLECTED"] },
      { key: "note", label: "Note (optional)", placeholder: "Add proof details" },
    ],
    submitLabel: "Record return",
  },
  problem: {
    title: "Report a delivery problem",
    description: "Creates a support ticket linked to this delivery.",
    fields: [
      { key: "category", label: "Category", options: ["Address", "Payment", "Safety", "App issue", "Other"] },
      { key: "note", label: "What happened?", placeholder: "Describe the problem" },
    ],
    submitLabel: "Send report",
  },
  cash: {
    title: "Cash reconciliation",
    description: "Count the cash collected for this COD order.",
    fields: [
      { key: "notes2000", label: "₹2000 notes", keyboardType: "number-pad", placeholder: "0" },
      { key: "notes500", label: "₹500 notes", keyboardType: "number-pad", placeholder: "0" },
      { key: "notes200", label: "₹200 notes", keyboardType: "number-pad", placeholder: "0" },
      { key: "notes100", label: "₹100 notes", keyboardType: "number-pad", placeholder: "0" },
      { key: "notes50", label: "₹50 notes", keyboardType: "number-pad", placeholder: "0" },
    ],
    submitLabel: "Save cash tally",
  },
};

const EXCEPTION_PATHS: Record<Exclude<Sheet, null>, string> = {
  "not-ready": "not-ready",
  "customer-unavailable": "customer-unavailable",
  return: "return-to-restaurant",
  problem: "problems",
  cash: "cash-reconciliation",
};

function Login({ onDone }: { onDone: () => void }) {
  const [phone, setPhone] = useState(""); const [code, setCode] = useState(""); const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false); const [err, setErr] = useState(""); const [devCode, setDevCode] = useState("");
  const run = async (fn: () => Promise<void>) => { setBusy(true); setErr(""); try { await fn(); } catch (e) { setErr(msg(e)); } finally { setBusy(false); } };
  return (
    <View style={[s.screen, { justifyContent: "center" }]}>
      <Text style={{ fontSize: 14, fontWeight: "800", color: c.chili, letterSpacing: 2 }}>SAVOUR RIDER</Text>
      <Text style={t.h1}>{sent ? "Enter the code" : "Deliver with Savour"}</Text>
      <Text style={t.sub}>{sent ? `We sent a 6-digit code to +91 ${phone}` : "Sign in with your mobile number."}</Text>
      {!sent ? <Field keyboardType="number-pad" maxLength={10} placeholder="10-digit mobile number" value={phone} onChangeText={setPhone} />
             : <Field keyboardType="number-pad" maxLength={6} placeholder="• • • • • •" value={code} onChangeText={setCode} autoFocus />}
      {!!devCode && <Banner tone="warn" text={`Development OTP: ${devCode}`} />}
      {!!err && <Banner tone="bad" text={err} />}
      <Btn busy={busy} disabled={sent ? code.length !== 6 : phone.length !== 10} label={sent ? "Verify" : "Send code"}
        onPress={() => run(async () => {
          if (!sent) { const r = await api<{ ok: boolean; devCode?: string }>("/rider/auth/otp/request", { body: { phone: `+91${phone}` } }); setDevCode(r.devCode ?? ""); if (r.devCode) setCode(r.devCode); setSent(true); }
          else { const r = await api<{ token: string; refreshToken?: string }>("/rider/auth/otp/verify", { body: { phone: `+91${phone}`, code } }); await session.clear(); await session.set(r.token, r.refreshToken); onDone(); }
        })} />
      {sent && <Btn kind="ghost" label="Change number" onPress={() => { setSent(false); setCode(""); }} />}
    </View>
  );
}

function Countdown({ iso, onEnd }: { iso: string; onEnd: () => void }) {
  const [left, setLeft] = useState(Math.max(0, Math.ceil((Date.parse(iso) - Date.now()) / 1000)));
  useEffect(() => { const i = setInterval(() => { const l = Math.max(0, Math.ceil((Date.parse(iso) - Date.now()) / 1000)); setLeft(l); if (!l) { clearInterval(i); onEnd(); } }, 1000); return () => clearInterval(i); }, [iso, onEnd]);
  return <Text style={{ fontSize: 28, fontWeight: "800", color: left <= 10 ? c.bad : c.ink }}>{left}s</Text>;
}

function OfferCard({ o, refresh }: { o: Offer; refresh: () => void }) {
  const [busy, setBusy] = useState(false); const [err, setErr] = useState("");
  const act = async (a: "accept" | "reject") => { setBusy(true); setErr(""); try { await sendAction(`/rider/offers/${o.id}/${a}`, { method: "POST", body: {}, idem: `${o.id}:${a.toUpperCase()}` }); refresh(); } catch (e) { setErr(msg(e)); refresh(); } finally { setBusy(false); } };
  return (
    <Card tone="warn">
      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}><Text style={t.h2}>New delivery</Text><Countdown iso={o.expiresAt} onEnd={refresh} /></View>
      <Text style={t.h2}>{o.restaurantName}</Text><Text style={t.sub}>Pickup · {o.pickupArea}</Text><Text style={t.sub}>Drop · {o.dropArea}</Text>
      <View style={{ flexDirection: "row", gap: 12, marginTop: 6 }}>
        <Stat label="To restaurant" value={`${o.pickupKm.toFixed(1)} km`} /><Stat label="Trip" value={`${o.tripKm.toFixed(1)} km`} />
        {o.payoutPaise != null && <Stat label="You earn" value={rupees(o.payoutPaise)} />}
      </View>
      {!!err && <Banner tone="bad" text={err} />}
      <Btn busy={busy} label="Accept" onPress={() => act("accept")} /><Btn kind="ghost" disabled={busy} label="Reject" onPress={() => act("reject")} />
    </Card>
  );
}

function ActiveDelivery({ d, refresh }: { d: Delivery; refresh: () => void }) {
  const [otp, setOtp] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [sheet, setSheet] = useState<Sheet>(null);
  const [sheetBusy, setSheetBusy] = useState(false);
  const [sheetErr, setSheetErr] = useState("");
  const [exception, setException] = useState("");
  const [returnRequired, setReturnRequired] = useState(false);
  const [cash, setCash] = useState<{ collectedPaise: number; duePaise: number; status: string } | null>(null);
  const [sheetId, setSheetId] = useState("");
  const exceptionSeq = useRef(0);
  const otpResendSeq = useRef(0);
  const toCust = d.stage === "TO_CUSTOMER";

  useEffect(() => {
    setSheet(null);
    setException("");
    setCash(null);
    setReturnRequired(d.exception === "CUSTOMER_UNAVAILABLE");
  }, [d.id, d.exception]);

  async function post<T>(path: string, body: object = {}, idem = deliveryActionKey(d.id, path)): Promise<T> {
    return sendAction<T>(`/rider/deliveries/${d.id}/${path}`, {
      method: "POST",
      body,
      idem,
    });
  }

  const step = async (path: string, body: object = {}, idem?: string) => {
    setBusy(true); setErr("");
    try { await post(path, body, idem); refresh(); }
    catch (e) { setErr(msg(e)); }
    finally { setBusy(false); }
  };

  const openSheet = (next: Exclude<Sheet, null>) => {
    exceptionSeq.current += 1;
    setSheetId(`${d.id}-ex-${exceptionSeq.current}`);
    setSheetErr("");
    setSheet(next);
  };

  const submitSheet = async (values: Record<string, string>) => {
    if (!sheet) return;
    const current = sheet;
    setSheetBusy(true); setSheetErr("");
    try {
      let body: object = { note: values.note ?? "" };
      if (current === "not-ready") body = { reason: values.reason || "Other", note: values.note ?? "" };
      if (current === "customer-unavailable") body = { reason: values.reason || "Other", note: values.note ?? "" };
      if (current === "return") body = { reason: values.reason || "Other", codDisposition: values.cod || "HELD", note: values.note ?? "" };
      if (current === "problem") body = { category: values.category || "Other", note: values.note ?? "" };
      if (current === "cash") {
        const count = (key: string) => Math.max(0, Number(values[key] || 0));
        const denominations = {
          notes2000: count("notes2000"), notes500: count("notes500"), notes200: count("notes200"),
          notes100: count("notes100"), notes50: count("notes50"),
        };
        body = {
          denominations,
          collectedPaise: denominations.notes2000 * 200000 + denominations.notes500 * 50000 +
            denominations.notes200 * 20000 + denominations.notes100 * 10000 + denominations.notes50 * 5000,
        };
      }

      const idem = `${sheetId || deliveryActionKey(d.id, current)}:${ACTION_NAMES[EXCEPTION_PATHS[current]] ?? current.toUpperCase()}`;
      const r = await post<ExceptionResult>(EXCEPTION_PATHS[current], body, idem);
      if (current === "not-ready") {
        const until = r.waitUntil ? new Date(r.waitUntil).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "soon";
        setException(`Order not ready. Wait until ${until}, then try pickup again.`);
      }
      if (current === "customer-unavailable") { setException("Customer marked unavailable. Return the order to the restaurant."); setReturnRequired(true); }
      if (current === "return") { setException("Return to restaurant recorded."); setReturnRequired(false); }
      if (current === "problem") setException(`Report sent${r.ticketId ? ` · ${r.ticketId}` : ""}.`);
      if (current === "cash") setCash({ collectedPaise: r.collectedPaise ?? 0, duePaise: r.duePaise ?? 0, status: r.status ?? "PENDING" });
      setSheet(null);
      refresh();
    } catch (e) { setSheetErr(msg(e)); }
    finally { setSheetBusy(false); }
  };

  return (
    <>
      <Card tone="go">
        <Text style={t.sub}>Order {d.orderCode}</Text>
        <Text style={t.h2}>{toCust ? "Deliver to customer" : d.stage === "AT_RESTAURANT" ? "Collect the order" : "Go to restaurant"}</Text>
        <Text style={t.body}>{toCust ? d.customerName : d.restaurantName}</Text>
        <Text style={t.sub}>{toCust ? d.customerAddress : d.restaurantAddress}</Text>
        {!!(toCust ? d.customerPhoneMasked : d.restaurantPhoneMasked) && (
          <Text style={t.sub}>{toCust ? d.customerPhoneMasked : d.restaurantPhoneMasked}</Text>
        )}
        {!!d.instructions && toCust && <Banner tone="warn" text={d.instructions} />}
        {!!d.codPaise && <Banner tone="warn" text={`Collect ${rupees(d.codPaise)} in cash from the customer.`} />}
        {!!exception && <Banner tone="warn" text={exception} />}
        {(toCust ? d.customerLat != null : true) && (
          <Btn kind="ghost" label="Navigate" onPress={() => toCust ? navigate(d.customerLat!, d.customerLng!) : navigate(d.restaurantLat, d.restaurantLng)} />
        )}
        {d.stage === "TO_RESTAURANT" && <Btn busy={busy} label="I've arrived" onPress={() => step("arrived")} />}
        {d.stage === "AT_RESTAURANT" && (
          <>
            <Btn busy={busy} label="Picked up" onPress={() => step("pickup")} />
            <Btn kind="ghost" disabled={busy} label="Order not ready" onPress={() => openSheet("not-ready")} />
          </>
        )}
        {toCust && (
          <>
            <Field keyboardType="number-pad" maxLength={4} placeholder="Customer delivery code" value={otp} onChangeText={setOtp} />
            <Btn kind="ghost" disabled={busy} label="Resend customer OTP" onPress={() => {
              otpResendSeq.current += 1;
              step("otp/resend", {}, `${d.id}:OTP_RESEND:${otpResendSeq.current}`);
            }} />
            <Btn busy={busy} label="Customer unavailable" onPress={() => openSheet("customer-unavailable")} />
            {!!d.codPaise && (
              <Btn kind="ghost" label={cash ? `Cash tallied · ${rupees(cash.collectedPaise)}` : "Count cash"} onPress={() => openSheet("cash")} />
            )}
            {returnRequired && <Btn label="Return to restaurant" onPress={() => openSheet("return")} />}
            <Btn
              busy={busy}
              disabled={otp.length < 4 || (!!d.codPaise && !cash)}
              label="Complete delivery"
              onPress={() => step("complete", { otp, ...(d.codPaise ? { cash: { collectedPaise: cash?.collectedPaise ?? 0 } } : {}) })}
            />
          </>
        )}
        {!!err && <Banner tone="bad" text={err} />}
        <Btn kind="ghost" disabled={busy} label="Report a problem" onPress={() => openSheet("problem")} />
      </Card>
      {!!sheet && (
        <ExceptionForm
          title={EXCEPTION_SHEETS[sheet].title}
          description={EXCEPTION_SHEETS[sheet].description}
          fields={EXCEPTION_SHEETS[sheet].fields}
          submitLabel={EXCEPTION_SHEETS[sheet].submitLabel}
          busy={sheetBusy}
          error={sheetErr}
          onSubmit={submitSheet}
          onCancel={() => setSheet(null)}
        />
      )}
    </>
  );
}

function Home({ onLogout, onOpenOnboarding, onOpenProfile, onOpenSupport, onOpenEarnings }: {
  onLogout: () => void;
  onOpenOnboarding: (rider: Rider) => void;
  onOpenProfile: (rider: Rider) => void;
  onOpenSupport: (deliveryId?: string) => void;
  onOpenEarnings: () => void;
}) {
  const [rider, setRider] = useState<Rider | null>(null); const [offer, setOffer] = useState<Offer | null>(null);
  const [active, setActive] = useState<Delivery | null>(null); const [earn, setEarn] = useState<Earnings | null>(null);
  const [err, setErr] = useState(""); const [stale, setStale] = useState(false); const [toggling, setToggling] = useState(false);
  const online = !!rider && rider.status !== "OFFLINE";
  const load = useCallback(async () => {
    try {
      await flushActions();
      const me = await api<Rider>("/rider/me"); setRider(me);
      const [o, a, e] = await Promise.all([api<{ offer: Offer | null }>("/rider/offers/current"), api<{ delivery: Delivery | null }>("/rider/deliveries/active"), api<Earnings>("/rider/earnings/summary")]);
      setOffer(o.offer); setActive(a.delivery); setEarn(e); setStale(false); setErr("");
      if (me.status !== "OFFLINE") ensureTracking(!!a.delivery).catch(() => {}); else stopTracking().catch(() => {});
    } catch (e) { if (e instanceof ApiError && e.status === 401) onLogout(); else { setStale(true); setErr(msg(e)); } }
  }, [onLogout]);
  const loadRef = useRef(load); loadRef.current = load;
  useEffect(() => { loadRef.current(); const i = setInterval(() => loadRef.current(), offer || active ? 8000 : 20000); const sub = AppState.addEventListener("change", (st) => st === "active" && loadRef.current()); return () => { clearInterval(i); sub.remove(); }; }, [!!offer, !!active]);
  const toggle = async (on: boolean) => {
    setToggling(true); setErr("");
    try {
      if (on && Platform.OS !== "web") {
        if ((await ensurePermission()) !== "granted") {
          setErr("Location permission (Allow all the time) is required to go online.");
          return;
        }
      }
      await api("/rider/availability", { body: { status: on ? "AVAILABLE" : "OFFLINE" } }); await load();
    } catch (e) { setErr(msg(e)); } finally { setToggling(false); }
  };
  if (!rider) return <View style={s.screen}><Text style={t.sub}>{err || "Loading…"}</Text>{!!err && <Btn label="Retry" onPress={load} />}</View>;
  if (rider.onboarding !== "APPROVED") return (
    <ScrollView contentContainerStyle={[s.screen, { flexGrow: 1 }]}>
      <Text style={t.h1}>{rider.onboarding === "PENDING" ? "Verification in progress" : rider.onboarding === "INCOMPLETE" ? "Finish your registration" : `Account ${rider.onboarding.toLowerCase()}`}</Text>
      <Text style={t.sub}>You can go online once Savour approves your account.</Text>
      <Btn label={rider.onboarding === "INCOMPLETE" ? "Finish registration" : "View registration"} onPress={() => onOpenOnboarding(rider)} />
      <Btn kind="ghost" label="Profile" onPress={() => onOpenProfile(rider)} />
      <Btn kind="ghost" label="Help & SOS" onPress={() => onOpenSupport()} />
      <Btn kind="ghost" label="Refresh" onPress={load} />
      <Btn kind="ghost" label="Sign out" onPress={onLogout} />
    </ScrollView>);
  return (
    <ScrollView contentContainerStyle={[s.screen, { flexGrow: 1 }]}>
      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
        <Text style={t.sub}>Hi, {rider.fullName.split(" ")[0]}</Text>
        <Btn kind="ghost" label="Profile" onPress={() => onOpenProfile(rider)} />
      </View>
      {stale && <Banner tone="warn" text="Connection problem — showing last known state." />}
      {!!err && <Banner tone="bad" text={err} />}
      <Card tone={online ? "go" : undefined}>
        <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
          <View><Text style={t.h1}>{online ? "Online" : "Offline"}</Text><Text style={t.sub}>{online ? "Location is being shared" : "Location sharing is off"}</Text></View>
          <Switch value={online} disabled={toggling || !!active} onValueChange={toggle} trackColor={{ true: c.go, false: c.line }} style={{ transform: [{ scale: 1.4 }] }} />
        </View>
      </Card>
      {offer && <OfferCard o={offer} refresh={load} />}
      {active && <ActiveDelivery d={active} refresh={load} />}
      {!offer && !active && online && <Card><Text style={t.h2}>Waiting for orders</Text><Text style={t.sub}>Stay in a busy area. You'll get an offer here.</Text></Card>}
      <Card>
        <View style={{ flexDirection: "row", gap: 12 }}><Stat label="Today" value={earn ? rupees(earn.todayPaise) : "—"} /><Stat label="Deliveries" value={earn ? String(earn.deliveriesToday) : "—"} /></View>
        <View style={{ flexDirection: "row", gap: 12 }}><Stat label="This week" value={earn ? rupees(earn.weekPaise) : "—"} /><Stat label="Payable" value={earn ? rupees(earn.payablePaise) : "—"} /></View>
        <Btn kind="ghost" label="View earnings details" onPress={onOpenEarnings} />
      </Card>
      <Btn kind="ghost" label="Help & SOS" onPress={() => onOpenSupport(active?.id)} />
      <Btn kind="ghost" label="Sign out" disabled={!!active} onPress={onLogout} />
    </ScrollView>
  );
}

type Screen = "home" | "onboarding" | "profile" | "support" | "earnings";

export default function App() {
  const [authed, setAuthed] = useState<boolean | null>(null);
  const [screen, setScreen] = useState<Screen>("home");
  const [screenRider, setScreenRider] = useState<Rider | null>(null);
  const [supportDeliveryId, setSupportDeliveryId] = useState<string | undefined>();
  useEffect(() => { session.get().then((v) => { setAuthed(!!v); if (v) flushActions().catch(() => {}); }); }, []);

  const goHome = useCallback(() => { setScreenRider(null); setSupportDeliveryId(undefined); setScreen("home"); }, []);
  const openOnboarding = useCallback((rider: Rider) => { setScreenRider(rider); setScreen("onboarding"); }, []);
  const openProfile = useCallback((rider: Rider) => { setScreenRider(rider); setScreen("profile"); }, []);
  const openSupport = useCallback((deliveryId?: string) => { setSupportDeliveryId(deliveryId); setScreen("support"); }, []);
  const openEarnings = useCallback(() => { setScreen("earnings"); }, []);
  const out = useCallback(async () => {
    await stopTracking().catch(() => {});
    await clearBuffer().catch(() => {});
    await clearQueue().catch(() => {});
    await session.clear();
    goHome();
    setAuthed(false);
  }, [goHome]);

  let content = null;
  if (authed !== null) {
    if (!authed) content = <Login onDone={() => { goHome(); setAuthed(true); }} />;
    else if (screen === "onboarding" && screenRider) content = <Onboarding rider={screenRider} onBack={goHome} onDone={goHome} />;
    else if (screen === "profile" && screenRider) content = <ProfileScreen rider={screenRider} onBack={goHome} onLogout={out} onFinish={() => openOnboarding(screenRider)} />;
    else if (screen === "support") content = <SupportScreen onBack={goHome} deliveryId={supportDeliveryId} />;
    else if (screen === "earnings") content = <EarningsScreen onBack={goHome} />;
    else content = <Home onLogout={out} onOpenOnboarding={openOnboarding} onOpenProfile={openProfile} onOpenSupport={openSupport} onOpenEarnings={openEarnings} />;
  }
  return (<SafeAreaView style={{ flex: 1, backgroundColor: c.paper }}><StatusBar barStyle="dark-content" backgroundColor={c.paper} />
    {content}</SafeAreaView>);
}
