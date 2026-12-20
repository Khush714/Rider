"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { ApiRequestError, apiRequest } from "@/components/rider-v2/providers";
import { Button, Field } from "@/components/rider-v2/ui";
import { Icon, SavourMark } from "@/components/rider-v2/icons";
import { storeSessionToken } from "@/lib/redesign/client-session";

const DEMO_ACCOUNTS = [
  { name: "Arjun Mehta", phone: "9876543210", pin: "1234", zone: "Indiranagar" },
  { name: "Priya Nair", phone: "9876543211", pin: "4321", zone: "Koramangala" },
];

type OtpRequestResponse = { ok: boolean; devCode?: string };
type OtpVerifyResponse = { token?: string; rider?: { fullName?: string } };

export function SignInForm() {
  const router = useRouter();
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [step, setStep] = useState<"phone" | "code">("phone");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [restoring, setRestoring] = useState(true);
  const [resendIn, setResendIn] = useState(0);

  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(() => {
      if (!cancelled) setRestoring(false);
    }, 2500);

    void (async () => {
      try {
        await apiRequest("/api/rider-compat/rider/state");
        if (cancelled) return;
        window.clearTimeout(timer);
        router.replace("/rider/home");
      } catch {
        if (cancelled) return;
        window.clearTimeout(timer);
        setRestoring(false);
      }
    })();

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [router]);

  useEffect(() => {
    if (resendIn <= 0) return;
    const t = window.setTimeout(() => setResendIn((s) => s - 1), 1000);
    return () => window.clearTimeout(t);
  }, [resendIn]);

  const normalizedPhone = () => phone.replace(/\D/g, "").slice(0, 10);

  const requestOtp = async (nextPhone = phone) => {
    if (loading) return;
    setError(null);
    setNotice(null);
    const digits = nextPhone.replace(/\D/g, "").slice(0, 10);
    if (digits.length !== 10) {
      setError("Enter your 10-digit mobile number.");
      return;
    }
    setLoading(true);
    try {
      const result = await apiRequest<OtpRequestResponse>("/api/rider-compat/rider/auth/otp/request", {
        method: "POST",
        body: JSON.stringify({ phone: digits }),
      });
      setPhone(digits);
      setStep("code");
      setResendIn(30);
      if (result.devCode) {
        setCode(result.devCode);
        setNotice(`Dev OTP filled: ${result.devCode}`);
      } else {
        setNotice("OTP sent to your mobile number.");
      }
    } catch (requestError) {
      const err = requestError as ApiRequestError;
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const verifyOtp = async () => {
    if (loading) return;
    setError(null);
    const digits = normalizedPhone();
    if (digits.length !== 10) {
      setError("Enter your 10-digit mobile number.");
      setStep("phone");
      return;
    }
    if (!/^\d{4,6}$/.test(code.trim())) {
      setError("Enter the OTP you received.");
      return;
    }
    setLoading(true);
    try {
      const result = await apiRequest<OtpVerifyResponse>("/api/rider-compat/rider/auth/otp/verify", {
        method: "POST",
        body: JSON.stringify({ phone: digits, code: code.trim(), deviceLabel: "rider-web" }),
      });
      if (result.token) storeSessionToken(result.token);
      router.replace("/rider/home");
    } catch (requestError) {
      const err = requestError as ApiRequestError;
      setError(err.message);
      setLoading(false);
    }
  };

  const quickDemo = async (account: (typeof DEMO_ACCOUNTS)[number]) => {
    if (loading) return;
    setError(null);
    setNotice(null);
    setPhone(account.phone);
    setLoading(true);
    try {
      const req = await apiRequest<OtpRequestResponse>("/api/rider-compat/rider/auth/otp/request", {
        method: "POST",
        body: JSON.stringify({ phone: account.phone }),
      });
      const otp = req.devCode || account.pin;
      const result = await apiRequest<OtpVerifyResponse>("/api/rider-compat/rider/auth/otp/verify", {
        method: "POST",
        body: JSON.stringify({ phone: account.phone, code: otp, deviceLabel: "rider-web" }),
      });
      if (result.token) storeSessionToken(result.token);
      router.replace("/rider/home");
    } catch (requestError) {
      const err = requestError as ApiRequestError;
      setError(err.message || "Could not sign in demo account.");
      setLoading(false);
    }
  };

  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-[480px] flex-col px-6 pb-10 pt-[max(2.2rem,env(safe-area-inset-top))]">
      <div className="flex items-center gap-3">
        <SavourMark className="h-11 w-11" />
        <div>
          <p className="text-[1.15rem] font-extrabold leading-none tracking-tight text-ink">Savour</p>
          <p className="mt-1 text-[0.68rem] font-bold uppercase tracking-[0.18em] text-ink-muted">Rider</p>
        </div>
      </div>

      <div className="mt-10 animate-fade-up">
        <h1 className="text-[2.1rem] font-extrabold leading-[1.08] tracking-tight text-ink">
          Deliver with Savour.
        </h1>
        <p className="mt-3 max-w-[21rem] text-[0.95rem] leading-relaxed text-ink-soft">
          Sign in to go online, accept deliveries, navigate with live routes and track every rupee you earn.
        </p>
      </div>

      {restoring ? (
        <p className="mt-6 flex items-center gap-2 rounded-2xl bg-canvas-deep px-4 py-3 text-[0.82rem] font-medium text-ink-soft">
          <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-current border-t-transparent" />
          Checking for an existing session...
        </p>
      ) : null}

      <form
        className="sv-card mt-8 animate-fade-up space-y-4 p-5"
        onSubmit={(event) => {
          event.preventDefault();
          if (step === "phone") void requestOtp();
          else void verifyOtp();
        }}
      >
        <Field
          label="Mobile number"
          prefix="+91"
          type="tel"
          inputMode="numeric"
          autoComplete="tel"
          maxLength={10}
          placeholder="98765 43210"
          value={phone}
          onChange={(event) => {
            setPhone(event.target.value.replace(/\D/g, "").slice(0, 10));
            if (step === "code") { setStep("phone"); setCode(""); setNotice(null); }
          }}
          error={error && error.toLowerCase().includes("mobile") ? error : null}
        />

        {step === "code" ? (
          <Field
            label="OTP"
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            placeholder="Enter 6-digit OTP"
            value={code}
            onChange={(event) => setCode(event.target.value.replace(/\D/g, "").slice(0, 6))}
            hint="Enter the OTP sent to your registered mobile number."
            error={error && !error.toLowerCase().includes("mobile") ? error : null}
          />
        ) : null}

        {notice ? (
          <p className="rounded-2xl bg-brand-tint px-4 py-3 text-[0.8rem] font-medium text-brand">{notice}</p>
        ) : null}

        <Button type="submit" size="lg" fullWidth loading={loading}>
          {loading ? (step === "phone" ? "Sending OTP..." : "Verifying...") : step === "phone" ? "Send OTP" : "Sign in"}
          {!loading ? <Icon name="arrowRight" className="h-4 w-4" /> : null}
        </Button>

        {step === "code" ? (
          <button
            type="button"
            disabled={loading || resendIn > 0}
            onClick={() => void requestOtp()}
            className="w-full text-center text-[0.8rem] font-semibold text-ink-soft underline-offset-2 hover:underline disabled:opacity-60"
          >
            {resendIn > 0 ? `Resend OTP in ${resendIn}s` : "Resend OTP"}
          </button>
        ) : null}
      </form>

      {error && !loading ? (
        <p
          role="alert"
          className="mt-4 flex items-start gap-2 rounded-2xl bg-danger-soft px-4 py-3 text-[0.82rem] font-medium leading-snug text-danger"
        >
          <Icon name="alert" className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{error}</span>
        </p>
      ) : null}

      <div className="mt-6 animate-fade-up rounded-[1.5rem] border border-dashed border-line-strong bg-surface-muted p-4">
        <div className="flex items-center gap-2">
          <Icon name="info" className="h-4 w-4 text-ink-muted" />
          <p className="text-[0.72rem] font-bold uppercase tracking-[0.14em] text-ink-muted">Demo partner access</p>
        </div>
        <div className="mt-3 space-y-2">
          {DEMO_ACCOUNTS.map((account) => (
            <button
              key={account.phone}
              type="button"
              disabled={loading}
              onClick={() => void quickDemo(account)}
              className="flex w-full items-center gap-3 rounded-2xl border border-line bg-surface px-3.5 py-3 text-left transition active:scale-[0.99] disabled:opacity-60"
            >
              <span className="grid h-9 w-9 place-items-center rounded-full bg-brand-tint text-brand">
                <Icon name="bike" className="h-4 w-4" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[0.86rem] font-bold text-ink">{account.name}</span>
                <span className="tnum block text-[0.76rem] text-ink-soft">
                  {account.phone} · {account.zone}
                </span>
              </span>
              <Icon name="chevronRight" className="h-4 w-4 shrink-0 text-ink-muted" />
            </button>
          ))}
        </div>
        <p className="mt-3 text-[0.72rem] leading-snug text-ink-muted">
          Demo partners sign in with a dev OTP in this environment.
        </p>
      </div>

      <p className="mt-auto pt-8 text-center text-[0.7rem] leading-relaxed text-ink-muted">
        By continuing you agree to Savour&apos;s partner terms and privacy policy. Never use the app while riding.
      </p>
    </div>
  );
}
