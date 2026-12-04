
import React, { useEffect, useState } from "react";
import { ScrollView, Text, View } from "react-native";
import { api, ApiError, BankAccount, Rider, RiderDocument, RiderProfile } from "./api";
import { Banner, Btn, Card, Field, s } from "./ui";
import { c, t } from "./theme";

const msg = (e: unknown) => (e instanceof ApiError ? e.message : "Something went wrong.");

const DOC_TYPES = ["AADHAAR", "DRIVING_LICENCE", "VEHICLE_RC", "INSURANCE", "PROFILE_PHOTO"] as const;
type DocType = (typeof DOC_TYPES)[number];
const DOC_LABEL: Record<DocType, string> = {
  AADHAAR: "Aadhaar",
  DRIVING_LICENCE: "Driving licence",
  VEHICLE_RC: "Vehicle registration",
  INSURANCE: "Vehicle insurance",
  PROFILE_PHOTO: "Profile photo",
};

const statusTone = (status: string): "go" | "warn" | "bad" =>
  status === "VERIFIED" ? "go" : status === "REJECTED" || status === "EXPIRED" ? "bad" : "warn";

export function Onboarding({
  rider,
  onBack,
  onDone,
}: {
  rider: Rider;
  onBack: () => void;
  onDone: () => Promise<void> | void;
}) {
  const [step, setStep] = useState(0);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [docs, setDocs] = useState<RiderDocument[]>([]);
  const [docError, setDocError] = useState("");
  const [busyDoc, setBusyDoc] = useState<DocType | null>(null);
  const [requestedDocs, setRequestedDocs] = useState<Record<string, boolean>>({});
  const [form, setForm] = useState({
    fullName: rider.fullName ?? "",
    email: "",
    city: "",
    vehicleType: "",
    vehicleNumber: "",
    emergencyContact: "",
  });
  const [bank, setBank] = useState({
    accountHolder: "",
    accountNumber: "",
    ifsc: "",
    upiId: "",
  });

  const set = (key: keyof typeof form) => (value: string) => setForm((f) => ({ ...f, [key]: value }));
  const setBankField = (key: keyof typeof bank) => (value: string) => setBank((b) => ({ ...b, [key]: value }));

  const loadDocs = async () => {
    try {
      const rows = await api<RiderDocument[]>("/rider/documents");
      setDocs(Array.isArray(rows) ? rows : []);
      setDocError("");
    } catch (e) {
      setDocError(msg(e));
    }
  };

  useEffect(() => {
    void loadDocs();
  }, []);

  const saveProfile = async (advance: boolean) => {
    setBusy(true);
    setErr("");
    try {
      await api("/rider/profile", { method: "PATCH", body: form });
      if (advance) setStep(1);
    } catch (e) {
      setErr(msg(e));
    } finally {
      setBusy(false);
    }
  };

  const saveBank = async (advance: boolean) => {
    setBusy(true);
    setErr("");
    try {
      await api("/rider/bank", { method: "POST", body: bank });
      if (advance) setStep(3);
    } catch (e) {
      setErr(msg(e));
    } finally {
      setBusy(false);
    }
  };

  const requestLink = async (type: DocType) => {
    setBusyDoc(type);
    setErr("");
    try {
      await api("/rider/documents/upload-url", { body: { type } });
      setRequestedDocs((l) => ({ ...l, [type]: true }));
      await loadDocs();
    } catch (e) {
      setErr(msg(e));
    } finally {
      setBusyDoc(null);
    }
  };

  const submit = async () => {
    setBusy(true);
    setErr("");
    try {
      await api("/rider/onboarding/submit", { method: "POST", body: {} });
      await onDone();
    } catch (e) {
      setErr(msg(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <ScrollView contentContainerStyle={[s.screen, { flexGrow: 1 }]}>
      <Text style={t.h1}>Finish registration</Text>
      <Text style={t.sub}>Step {step + 1} of 4 · {rider.onboarding.toLowerCase()}</Text>
      {!!err && <Banner tone="bad" text={err} />}

      {step === 0 && (
        <Card>
          <Text style={t.h2}>Your details</Text>
          <Field placeholder="Full name" value={form.fullName} onChangeText={set("fullName")} />
          <Field placeholder="Email" keyboardType="email-address" autoCapitalize="none" value={form.email} onChangeText={set("email")} />
          <Field placeholder="City" value={form.city} onChangeText={set("city")} />
          <Field placeholder="Vehicle type (e.g. bike)" value={form.vehicleType} onChangeText={set("vehicleType")} />
          <Field placeholder="Vehicle number" autoCapitalize="characters" value={form.vehicleNumber} onChangeText={set("vehicleNumber")} />
          <Field placeholder="Emergency contact" keyboardType="phone-pad" value={form.emergencyContact} onChangeText={set("emergencyContact")} />
          <Btn busy={busy} label="Save & continue" onPress={() => saveProfile(true)} />
          <Btn kind="ghost" disabled={busy} label="Continue without saving" onPress={() => setStep(1)} />
        </Card>
      )}

      {step === 1 && (
        <Card>
          <Text style={t.h2}>Documents</Text>
          <Text style={t.sub}>Aadhaar, licence, vehicle papers and a photo are required for approval.</Text>
          {!!docError && <Banner tone="warn" text={docError} />}
          {DOC_TYPES.map((type) => {
            const doc = docs.find((d) => d.type === type);
            const requested = requestedDocs[type];
            return (
              <View key={type} style={{ gap: 6 }}>
                <Text style={t.body}>{DOC_LABEL[type]}</Text>
                <Text style={{ color: doc ? (statusTone(doc.status) === "go" ? c.go : statusTone(doc.status) === "bad" ? c.bad : c.warn) : c.sub, fontWeight: "700" }}>
                  {doc ? doc.status.toLowerCase() : "Not uploaded"}
                </Text>
                {!!doc?.rejectionReason && <Banner tone="warn" text={doc.rejectionReason} />}
                {!!requested && <Text style={t.sub}>Upload link requested. File upload is not wired in this client build yet.</Text>}
                <Btn kind="ghost" busy={busyDoc === type} label={requested ? "Request again" : "Request upload link"} onPress={() => requestLink(type)} />
              </View>
            );
          })}
          <Btn label="Continue" onPress={() => setStep(2)} />
        </Card>
      )}

      {step === 2 && (
        <Card>
          <Text style={t.h2}>Payout details</Text>
          <Text style={t.sub}>Used for delivery earnings. Stored encrypted on the server.</Text>
          <Field placeholder="Account holder name" value={bank.accountHolder} onChangeText={setBankField("accountHolder")} />
          <Field placeholder="Account number" keyboardType="number-pad" value={bank.accountNumber} onChangeText={setBankField("accountNumber")} />
          <Field placeholder="IFSC" autoCapitalize="characters" value={bank.ifsc} onChangeText={setBankField("ifsc")} />
          <Field placeholder="UPI ID (optional)" autoCapitalize="none" value={bank.upiId} onChangeText={setBankField("upiId")} />
          <Btn busy={busy} label="Save & continue" onPress={() => saveBank(true)} />
          <Btn kind="ghost" disabled={busy} label="Continue without saving" onPress={() => setStep(3)} />
        </Card>
      )}

      {step === 3 && (
        <Card>
          <Text style={t.h2}>Review & submit</Text>
          <Text style={t.sub}>{form.fullName || rider.fullName} · {form.city || "City not set"}</Text>
          <Text style={t.sub}>Vehicle: {form.vehicleNumber || "Not added"}</Text>
          <Text style={t.sub}>Documents on file: {docs.length}</Text>
          <Text style={t.sub}>Bank account: {bank.accountHolder || "Not added"}</Text>
          <Btn busy={busy} label="Submit for verification" onPress={submit} />
          <Btn kind="ghost" disabled={busy} label="Back to start" onPress={() => setStep(0)} />
        </Card>
      )}

      <Btn kind="ghost" label="Back to home" onPress={onBack} />
    </ScrollView>
  );
}

export function ProfileScreen({
  rider,
  onBack,
  onLogout,
  onFinish,
}: {
  rider: Rider;
  onBack: () => void;
  onLogout: () => void;
  onFinish: () => void;
}) {
  const [profile, setProfile] = useState<RiderProfile | null>(null);
  const [docs, setDocs] = useState<RiderDocument[]>([]);
  const [bank, setBank] = useState<BankAccount | null>(null);
  const [err, setErr] = useState("");
  const [loadErr, setLoadErr] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    void Promise.allSettled([
      api<RiderProfile>("/rider/profile"),
      api<RiderDocument[]>("/rider/documents"),
      api<BankAccount>("/rider/bank"),
    ]).then(([p, d, b]) => {
      if (!alive) return;
      if (p.status === "fulfilled") setProfile(p.value);
      if (d.status === "fulfilled") setDocs(Array.isArray(d.value) ? d.value : []);
      if (b.status === "fulfilled") setBank(b.value);
      if ([p, d, b].some((r) => r.status === "rejected")) setLoadErr("Profile details could not be loaded — check your connection and backend.");
    });
    return () => {
      alive = false;
    };
  }, []);

  const signOutEverywhere = async () => {
    setBusy(true);
    setErr("");
    try {
      await api("/rider/auth/logout", { method: "POST", body: { all: true } });
      onLogout();
    } catch (e) {
      setErr(msg(e));
    } finally {
      setBusy(false);
    }
  };

  const na = loadErr ? "Unavailable" : "Not added";
  return (
    <ScrollView contentContainerStyle={[s.screen, { flexGrow: 1 }]}>
      <Text style={t.h1}>Profile</Text>
      <Text style={t.sub}>{rider.onboarding.toLowerCase()} · {rider.status.toLowerCase()}</Text>
      {!!err && <Banner tone="bad" text={err} />}
      {!!loadErr && <Banner tone="warn" text={loadErr} />}
      <Btn label={rider.onboarding === "APPROVED" ? "View registration" : "Finish registration"} onPress={onFinish} />

      <Card>
        <Text style={t.h2}>Details</Text>
        <Text style={t.body}>{profile?.fullName || rider.fullName}</Text>
        <Text style={t.sub}>Email: {profile?.email || na}</Text>
        <Text style={t.sub}>City: {profile?.city || na}</Text>
        <Text style={t.sub}>Vehicle: {profile?.vehicleNumber || na}</Text>
        <Text style={t.sub}>Emergency contact: {profile?.emergencyContact || na}</Text>
      </Card>

      <Card>
        <Text style={t.h2}>Documents</Text>
        {docs.length === 0 ? <Text style={t.sub}>{loadErr ? "Documents unavailable." : "No document records yet."}</Text> : docs.map((d) => (
          <View key={d.id} style={{ flexDirection: "row", justifyContent: "space-between" }}>
            <Text style={t.body}>{d.type}</Text>
            <Text style={{ color: statusTone(d.status) === "go" ? c.go : statusTone(d.status) === "bad" ? c.bad : c.warn, fontWeight: "700" }}>
              {d.status.toLowerCase()}
            </Text>
          </View>
        ))}
      </Card>

      <Card>
        <Text style={t.h2}>Payouts</Text>
        <Text style={t.sub}>Holder: {bank?.accountHolder || na}</Text>
        <Text style={t.sub}>Account: {bank?.accountNumberMasked || na}</Text>
        <Text style={t.sub}>IFSC: {bank?.ifsc || na}</Text>
        <Text style={t.sub}>UPI: {bank?.upiId || na}</Text>
        <Text style={t.sub}>Status: {bank ? bank.verificationStatus.toLowerCase() : loadErr ? "Unavailable" : "Not verified"}</Text>
      </Card>

      <Card>
        <Text style={t.h2}>Security</Text>
        <Btn kind="danger" busy={busy} label="Sign out everywhere" onPress={signOutEverywhere} />
      </Card>

      <Btn kind="ghost" label="Back" onPress={onBack} />
    </ScrollView>
  );
}
