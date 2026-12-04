"use client";
/* eslint-disable @typescript-eslint/no-explicit-any */
import { useEffect, useState } from "react";
import { ApiFail, riderApi } from "@/lib/client-api";
import { Badge, Field, Icon, Spinner, statusTone } from "@/components/ui";

const DOC_LABEL: Record<string, string> = {
  PROFILE_PHOTO: "Profile photo", AADHAAR: "Aadhaar card", PAN: "PAN card", BANK_PROOF: "Bank passbook / cancelled cheque", DRIVING_LICENSE: "Driving licence", VEHICLE_RC: "Vehicle RC",
};
const VEHICLES = [["BICYCLE", "Bicycle"], ["SCOOTER", "Scooter"], ["BIKE", "Motorbike"], ["EV_SCOOTER", "EV scooter"]];

export function StatusScreen({ rider, onLogout, onEdit }: { rider: any; onLogout: () => void; onEdit: () => void }) {
  const s = rider.onboardingStatus as string;
  const map: Record<string, { icon: string; title: string; body: string; tone: string }> = {
    PENDING_VERIFICATION: { icon: "clock", title: "Verification in progress", body: "Our team is reviewing your documents. This usually takes less than 24 hours. We'll notify you the moment you're approved.", tone: "bg-warn-50 text-warn" },
    REJECTED: { icon: "alert", title: "Application needs changes", body: rider.statusReason ?? "Please review your details and resubmit.", tone: "bg-bad-50 text-bad" },
    SUSPENDED: { icon: "lock", title: "Account suspended", body: rider.statusReason ?? "Contact support for details.", tone: "bg-bad-50 text-bad" },
    DEACTIVATED: { icon: "lock", title: "Account deactivated", body: "This account is no longer active.", tone: "bg-bad-50 text-bad" },
  };
  const m = map[s];
  return (
    <div className="mx-auto flex min-h-dvh max-w-md flex-col px-6 py-10">
      <div className="flex-1">
        <div className={`mb-6 grid h-16 w-16 place-items-center rounded-3xl ${m.tone}`}><Icon name={m.icon} size={30} /></div>
        <Badge tone={statusTone(s)} dot>{s.replace(/_/g, " ")}</Badge>
        <h1 className="mt-3 text-3xl font-extrabold tracking-tight">{m.title}</h1>
        <p className="mt-3 text-[16px] leading-relaxed text-ink-2">{m.body}</p>
        {s === "PENDING_VERIFICATION" && (
          <div className="card mt-8 divide-y divide-line">
            {rider.documents.map((d: any) => (
              <div key={d.id} className="flex items-center justify-between p-4">
                <span className="text-[15px] font-medium">{DOC_LABEL[d.kind] ?? d.kind}</span>
                <Badge tone={statusTone(d.status)}>{d.status.toLowerCase()}</Badge>
              </div>
            ))}
          </div>
        )}
      </div>
      <div className="space-y-3">
        {s === "REJECTED" && <button className="btn btn-brand w-full" onClick={onEdit}>Update application</button>}
        <button className="btn btn-ghost w-full" onClick={onLogout}>Sign out</button>
      </div>
    </div>
  );
}

export function Onboarding({ rider, refresh, onLogout, toast }: { rider: any; refresh: () => Promise<void>; onLogout: () => void; toast: (t: string, tone?: "ok" | "err") => void }) {
  const [step, setStep] = useState(0);
  const [busy, setBusy] = useState(false);
  const [f, setF] = useState({
    fullName: rider.fullName ?? "", address: rider.address ?? "", city: rider.city ?? "Bharuch", emergencyName: rider.emergencyName ?? "", emergencyPhone: rider.emergencyPhone?.replace("+91", "") ?? "",
    vehicleType: rider.vehicleType ?? "SCOOTER", vehicleRegistration: rider.vehicleRegistration ?? "", holder: rider.bank?.holder ?? "", accountNumber: "", ifsc: rider.bank?.ifsc ?? "", upiId: "",
  });
  const [terms, setTerms] = useState(false);
  const [consent, setConsent] = useState(false);
  const [training, setTraining] = useState<any>(null);
  const [answers, setAnswers] = useState<Record<string, number>>({});
  const [trainingError, setTrainingError] = useState("");
  const set = (k: string, v: string) => setF((p) => ({ ...p, [k]: v }));
  const steps = ["About you", "Vehicle & payout", "Documents", "Safety training", "Agreements"];

  useEffect(() => {
    let active = true;
    void riderApi<any>("onboarding/training").then((value) => { if (active) setTraining(value); }).catch(() => undefined);
    return () => { active = false; };
  }, []);

  const fail = (e: unknown) => {
    if (e instanceof ApiFail) {
      if (e.code === "TRAINING_RETRY_REQUIRED") setTrainingError(e.message);
      const d = e.details as any;
      toast(Array.isArray(d) && d[0]?.message ? `${d[0].path}: ${d[0].message}` : d?.missing ? `Still missing: ${d.missing.join(", ")}` : e.message, "err");
    } else toast("Something went wrong", "err");
  };
  async function run(fn: () => Promise<void>) { setBusy(true); try { await fn(); } catch (e) { fail(e); } finally { setBusy(false); } }

  const saveAbout = () => run(async () => {
    await riderApi("profile", { method: "PUT", body: { fullName: f.fullName, address: f.address, city: f.city, emergencyName: f.emergencyName, emergencyPhone: f.emergencyPhone } });
    await refresh(); setStep(1);
  });
  const saveVehicle = () => run(async () => {
    await riderApi("profile", { method: "PUT", body: { vehicleType: f.vehicleType, ...(f.vehicleType !== "BICYCLE" ? { vehicleRegistration: f.vehicleRegistration } : {}) } });
    if (f.accountNumber || !rider.bank) await riderApi("bank", { method: "PUT", body: { holder: f.holder, accountNumber: f.accountNumber, ifsc: f.ifsc, ...(f.upiId ? { upiId: f.upiId } : {}) } });
    await refresh(); setStep(2);
  });
  const completeTraining = () => run(async () => {
    setTrainingError("");
    const result = await riderApi<any>("onboarding/training/complete", { method: "POST", body: answers, retries: 0 });
    setTraining((current: any) => ({ ...current, completed: result.completed, score: result.score }));
    await refresh();
    toast(`Safety training passed (${result.score}/5)`);
  });
  const completeLesson = (lessonId: string) => run(async () => {
    await riderApi("onboarding/training/progress", { method: "POST", body: { lessonId }, retries: 0 });
    setTraining((current: any) => ({
      ...current,
      completedLessons: Math.min(current.lessons.length, (current.completedLessons ?? 0) + (current.lessons.find((l: any) => l.id === lessonId)?.completed ? 0 : 1)),
      lessons: current.lessons.map((l: any) => l.id === lessonId ? { ...l, completed: true } : l),
    }));
  });
  const upload = (kind: string, file: File) => run(async () => {
    const form = new FormData(); form.append("kind", kind); form.append("file", file);
    await riderApi("documents", { method: "POST", form }); await refresh(); toast("Uploaded securely");
  });
  const submit = () => run(async () => { await riderApi("onboarding/submit", { method: "POST", body: { acceptTerms: terms, locationConsent: consent } }); await refresh(); });

  const docs: Record<string, any> = Object.fromEntries(rider.documents.map((d: any) => [d.kind, d]));
  const allDocs = rider.requiredDocuments.every((k: string) => docs[k]);

  return (
    <div className="mx-auto flex min-h-dvh max-w-md flex-col px-5 pb-10 pt-6">
      <div className="mb-6 flex items-center justify-between">
        <button className="text-sm font-semibold text-ink-3" onClick={step === 0 ? onLogout : () => setStep(step - 1)}>{step === 0 ? "Sign out" : "← Back"}</button>
        <span className="text-sm font-semibold text-ink-3">Step {step + 1} of 4</span>
      </div>
      <div className="mb-6 flex gap-1.5">{steps.map((_, i) => <div key={i} className={`h-1.5 flex-1 rounded-full ${i <= step ? "bg-brand" : "bg-line"}`} />)}</div>
      <h1 className="text-3xl font-extrabold tracking-tight">{steps[step]}</h1>
      {rider.onboardingStatus === "REJECTED" && rider.statusReason && <div className="mt-3 rounded-2xl bg-bad-50 p-3 text-sm text-bad">Reviewer note: {rider.statusReason}</div>}

      <div className="mt-6 flex-1 space-y-4">
        {step === 0 && (<>
          <Field label="Full name (as on Aadhaar)"><input className="input" value={f.fullName} onChange={(e) => set("fullName", e.target.value)} autoComplete="name" /></Field>
          <Field label="Home address"><textarea className="input py-3" rows={2} value={f.address} onChange={(e) => set("address", e.target.value)} /></Field>
          <Field label="City"><input className="input" value={f.city} onChange={(e) => set("city", e.target.value)} /></Field>
          <div className="rounded-2xl bg-canvas p-4"><div className="mb-3 text-sm font-bold">Emergency contact</div>
            <div className="space-y-3">
              <input className="input" placeholder="Contact name" value={f.emergencyName} onChange={(e) => set("emergencyName", e.target.value)} />
              <input className="input" placeholder="Mobile number" inputMode="numeric" value={f.emergencyPhone} onChange={(e) => set("emergencyPhone", e.target.value)} />
            </div></div>
        </>)}
        {step === 1 && (<>
          <div className="grid grid-cols-2 gap-2.5">
            {VEHICLES.map(([k, l]) => (
              <button key={k} onClick={() => set("vehicleType", k)} className={`flex flex-col items-center gap-2 rounded-2xl border-2 p-4 font-semibold ${f.vehicleType === k ? "border-ink bg-white" : "border-line bg-white text-ink-2"}`}>
                <Icon name="bike" size={28} />{l}
              </button>
            ))}
          </div>
          {f.vehicleType !== "BICYCLE" && <Field label="Vehicle registration" hint="e.g. GJ16AB1234"><input className="input uppercase" value={f.vehicleRegistration} onChange={(e) => set("vehicleRegistration", e.target.value.toUpperCase())} /></Field>}
          <div className="rounded-2xl bg-canvas p-4"><div className="mb-3 flex items-center gap-2 text-sm font-bold"><Icon name="lock" size={16} />Payout account <span className="font-normal text-ink-3">· encrypted</span></div>
            <div className="space-y-3">
              <input className="input" placeholder="Account holder name" value={f.holder} onChange={(e) => set("holder", e.target.value)} />
              <input className="input" placeholder={rider.bank ? `•••• ${rider.bank.last4} (enter to change)` : "Account number"} inputMode="numeric" value={f.accountNumber} onChange={(e) => set("accountNumber", e.target.value.replace(/\D/g, ""))} />
              <input className="input uppercase" placeholder="IFSC" value={f.ifsc} onChange={(e) => set("ifsc", e.target.value.toUpperCase())} />
              <input className="input" placeholder="UPI ID (optional)" value={f.upiId} onChange={(e) => set("upiId", e.target.value)} />
            </div></div>
        </>)}
        {step === 2 && (<>
          <p className="text-sm text-ink-3">Documents are stored privately and visible only to verification staff. JPEG, PNG or PDF, up to 6 MB.</p>
          {rider.requiredDocuments.map((k: string) => {
            const d = docs[k];
            return (
              <label key={k} className="card flex cursor-pointer items-center gap-4 p-4">
                <div className={`grid h-11 w-11 place-items-center rounded-xl ${d ? "bg-go-50 text-go" : "bg-canvas text-ink-3"}`}><Icon name={d ? "check" : k === "PROFILE_PHOTO" ? "camera" : "upload"} /></div>
                <div className="flex-1"><div className="font-semibold">{DOC_LABEL[k]}</div><div className="text-[13px] text-ink-3">{d ? (d.status === "REJECTED" ? `Rejected: ${d.reason ?? "re-upload"}` : "Uploaded · tap to replace") : "Tap to upload"}</div></div>
                {d && <Badge tone={statusTone(d.status)}>{d.status.toLowerCase()}</Badge>}
                <input type="file" className="hidden" accept={k === "PROFILE_PHOTO" ? "image/*" : "image/*,application/pdf"} capture={k === "PROFILE_PHOTO" ? "user" : undefined} onChange={(e) => e.target.files?.[0] && upload(k, e.target.files[0])} />
              </label>
            );
          })}
        </>)}
        {step === 3 && (<>
          <p className="text-sm text-ink-3">Review each lesson and mark it complete, then answer all five questions. You need at least 4 correct.</p>
          <div className="space-y-2">{(training?.lessons ?? []).map((lesson: any) => <div key={lesson.id} className="card p-4"><div className="font-bold">{lesson.title}</div><p className="mt-1 text-sm text-ink-2">{lesson.body}</p><button className={`btn btn-sm mt-3 ${lesson.completed ? "btn-go" : "btn-ghost"}`} disabled={busy || lesson.completed} onClick={() => completeLesson(lesson.id)}>{lesson.completed ? "Lesson reviewed" : "Mark lesson reviewed"}</button></div>)}</div>
          {training?.lessons?.length > 0 && <div className="text-xs text-ink-3">{training.completedLessons}/{training.lessons.length} lessons reviewed</div>}
          {(training?.questions ?? []).map((question: any) => (
            <fieldset key={question.id} className="card space-y-2 p-4">
              <legend className="px-1 font-bold">{question.text}</legend>
              {question.options.map((option: string, index: number) => (
                <label key={option} className="flex items-start gap-3 rounded-xl bg-canvas p-3 text-sm">
                  <input type="radio" name={question.id} checked={answers[question.id] === index} onChange={() => setAnswers((previous) => ({ ...previous, [question.id]: index }))} />
                  <span>{option}</span>
                </label>
              ))}
            </fieldset>
          ))}
          {trainingError && <div className="rounded-2xl bg-bad-50 p-3 text-sm text-bad">{trainingError}</div>}
          {training?.completed && <div className="rounded-2xl bg-go-50 p-3 text-sm font-semibold text-go">Training completed · score {training.score}/5</div>}
        </>)}
        {step === 4 && (<>
          <div className="card divide-y divide-line">
            {[["Name", rider.fullName], ["Vehicle", `${rider.vehicleType ?? ""} ${rider.vehicleRegistration ?? ""}`], ["Payout", rider.bank ? `•••• ${rider.bank.last4}` : "—"], ["City", rider.city]].map(([a, b]) => <div key={a} className="flex justify-between p-4"><span className="text-ink-3">{a}</span><span className="font-semibold">{b || "—"}</span></div>)}
          </div>
          <label className="flex items-start gap-3 rounded-2xl bg-canvas p-4"><input type="checkbox" className="mt-1 h-5 w-5 accent-[var(--color-brand)]" checked={terms} onChange={(e) => setTerms(e.target.checked)} /><span className="text-sm leading-relaxed">I accept the <b>Delivery Partner Agreement</b> (v{rider.termsVersion}), including safe-riding, conduct and payout terms.</span></label>
          <label className="flex items-start gap-3 rounded-2xl bg-canvas p-4"><input type="checkbox" className="mt-1 h-5 w-5 accent-[var(--color-brand)]" checked={consent} onChange={(e) => setConsent(e.target.checked)} /><span className="text-sm leading-relaxed"><b>Location consent.</b> Savour collects your GPS location <b>only while you are online or on a delivery</b>, to assign nearby orders, guide you and show customers your progress. Nothing is collected while you are offline. Location history is deleted after 7 days.</span></label>
        </>)}
      </div>

      <div className="mt-8">
        <button className="btn btn-brand w-full" disabled={busy || (step === 2 && !allDocs) || (step === 3 && (!training?.questions?.length || (!training?.completed && (training.completedLessons !== training.lessons.length || Object.keys(answers).length !== 5)))) || (step === 4 && !(terms && consent))} onClick={step === 0 ? saveAbout : step === 1 ? saveVehicle : step === 2 ? () => setStep(3) : step === 3 ? training?.completed ? () => setStep(4) : completeTraining : submit}>
          {busy ? <Spinner /> : step === 4 ? "Submit for verification" : step === 3 ? training?.completed ? "Continue to agreement" : "Complete safety training" : "Continue"}
        </button>
      </div>
    </div>
  );
}
