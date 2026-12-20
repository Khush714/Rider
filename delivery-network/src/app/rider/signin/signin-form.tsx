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

type SignInResponse = { rider: { fullName: string }; token?: string };

export function SignInForm() {
  const router = useRouter();
  const [phone, setPhone] = useState("");
  const [pin, setPin] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [restoring, setRestoring] = useState(true);

  // If a session was already stored (cookie or bearer token), skip the form.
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

  const signIn = async (nextPhone = phone, nextPin = pin) => {
    if (loading) return;
    setError(null);
    if (nextPhone.replace(/\D/g, "").length !== 10) {
      setError("Enter your 10-digit mobile number.");
      return;
    }
    if (!/^\d{4}$/.test(nextPin)) {
      setError("Your Savour PIN is 4 digits.");
      return;
    }
    setLoading(true);
    try {
      const result = await apiRequest<SignInResponse>("/api/rider-compat/rider/auth/signin", {
        method: "POST",
        body: JSON.stringify({ phone: nextPhone, pin: nextPin }),
      });
      // Keep a cookie-free copy of the session so sign-in survives contexts
      // where cookies are blocked.
      if (result.token) storeSessionToken(result.token);
      router.replace("/rider/home");
    } catch (requestError) {
      const err = requestError as ApiRequestError;
      setError(err.message);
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
          Checking for an existing session…
        </p>
      ) : null}

      <form
        className="sv-card mt-8 animate-fade-up space-y-4 p-5"
        onSubmit={(event) => {
          event.preventDefault();
          void signIn();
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
          onChange={(event) => setPhone(event.target.value.replace(/\D/g, "").slice(0, 10))}
          error={error && error.toLowerCase().includes("mobile") ? error : null}
        />
        <Field
          label="Savour PIN"
          type="password"
          inputMode="numeric"
          autoComplete="current-password"
          maxLength={4}
          placeholder="4-digit PIN"
          value={pin}
          onChange={(event) => setPin(event.target.value.replace(/\D/g, "").slice(0, 4))}
          hint="Your PIN is set by Savour rider onboarding."
          error={error && !error.toLowerCase().includes("mobile") ? error : null}
        />
        <Button type="submit" size="lg" fullWidth loading={loading}>
          {loading ? "Signing in…" : "Sign in"}
          {!loading ? <Icon name="arrowRight" className="h-4 w-4" /> : null}
        </Button>
      </form>

      {error && !loading ? (
        <p
          role="alert"
          className="mt-4 flex items-start gap-2 rounded-2xl bg-danger-soft px-4 py-3 text-[0.82rem] font-medium leading-snug text-danger"
        >
          <Icon name="alert" className="mt-0.5 h-4 w-4 shrink-0" />
          <span>
            {error}
            <span className="mt-1 block font-normal opacity-80">
              Still stuck? Try a demo partner below — if that works, your number or PIN was mistyped.
            </span>
          </span>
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
              onClick={() => {
                setPhone(account.phone);
                setPin(account.pin);
                setError(null);
                void signIn(account.phone, account.pin);
              }}
              className="flex w-full items-center gap-3 rounded-2xl border border-line bg-surface px-3.5 py-3 text-left transition active:scale-[0.99] disabled:opacity-60"
            >
              <span className="grid h-9 w-9 place-items-center rounded-full bg-brand-tint text-brand">
                <Icon name="bike" className="h-4 w-4" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[0.86rem] font-bold text-ink">{account.name}</span>
                <span className="tnum block text-[0.76rem] text-ink-soft">
                  {account.phone} · PIN {account.pin} · {account.zone}
                </span>
              </span>
              <Icon name="chevronRight" className="h-4 w-4 shrink-0 text-ink-muted" />
            </button>
          ))}
        </div>
        <p className="mt-3 text-[0.72rem] leading-snug text-ink-muted">
          Demo partners are seeded in this environment. Tap one to sign in instantly.
        </p>
      </div>

      <p className="mt-auto pt-8 text-center text-[0.7rem] leading-relaxed text-ink-muted">
        By continuing you agree to Savour&apos;s partner terms and privacy policy. Never use the app while riding.
      </p>
    </div>
  );
}
