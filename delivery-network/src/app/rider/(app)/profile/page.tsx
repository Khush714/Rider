"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import useSWR from "swr";
import { ApiRequestError, apiRequest, useRiderState } from "@/components/rider-v2/providers";
import {
  Avatar,
  Button,
  Card,
  ConfirmDialog,
  ErrorState,
  PageHeader,
  SectionHeading,
  SegmentedControl,
  Skeleton,
  StatusPill,
  Toggle,
  useToast,
} from "@/components/rider-v2/ui";
import { Icon, type IconName } from "@/components/rider-v2/icons";
import { clearSessionToken } from "@/lib/redesign/client-session";
import { formatDay } from "@/lib/redesign/format";
import type { DocumentDTO, PreferencesDTO, RiderDTO } from "@/lib/redesign/types";

type ProfileResponse = {
  rider: RiderDTO;
  documents: DocumentDTO[];
  preferences: PreferencesDTO;
};

async function fetcher(url: string): Promise<ProfileResponse> {
  return apiRequest<ProfileResponse>(url);
}

const VEHICLE_LABELS: Record<string, string> = {
  motorcycle: "Motorcycle",
  scooter: "Scooter",
  bicycle: "Bicycle",
  ev: "Electric scooter",
};

const PREFERENCE_ROWS: { key: keyof PreferencesDTO; label: string; description: string }[] = [
  {
    key: "pushEnabled",
    label: "Push notifications",
    description: "Delivery requests, payouts and account updates.",
  },
  {
    key: "offerSound",
    label: "Offer sound & vibration",
    description: "Alert me when a new delivery is assigned.",
  },
  {
    key: "payoutAlerts",
    label: "Payout alerts",
    description: "Tell me when money moves to my bank.",
  },
  {
    key: "announcements",
    label: "Savour announcements",
    description: "Network updates, incentives and zone news.",
  },
  {
    key: "shareLocation",
    label: "Share live location",
    description: "Used for dispatch and navigation during deliveries.",
  },
];

export default function ProfilePage() {
  const router = useRouter();
  const toast = useToast();
  const { state, geo, refresh } = useRiderState();
  const { data, error, isLoading, mutate } = useSWR<ProfileResponse>("/api/rider-compat/rider/profile", fetcher, {
    revalidateOnFocus: true,
    shouldRetryOnError: false,
  });
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [uploadingKind, setUploadingKind] = useState<string | null>(null);
  const [confirmSignOut, setConfirmSignOut] = useState(false);
  const [signingOut, setSigningOut] = useState(false);

  const uploadDocumentFile = async (kind: string, file: File) => {
    if (file.size > 6 * 1024 * 1024) {
      toast({ tone: "error", title: "File is too large", message: "Choose a file smaller than 6 MB." });
      return;
    }
    const form = new FormData();
    form.append("kind", kind);
    form.append("file", file);
    setUploadingKind(kind);
    try {
      await apiRequest("/api/rider-compat/rider/documents/upload", { method: "POST", body: form });
      toast({ tone: "success", title: "Document uploaded", message: "Your document was uploaded securely." });
      await mutate();
    } catch (requestError) {
      const err = requestError as ApiRequestError;
      toast({ tone: "error", title: "Couldn't upload document", message: err.message });
    } finally {
      setUploadingKind(null);
    }
  };
  const updatePreference = async (key: keyof PreferencesDTO, value: boolean | string) => {
    if (!data) return;
    const optimistic: ProfileResponse = {
      ...data,
      preferences: { ...data.preferences, [key]: value } as PreferencesDTO,
    };
    await mutate(optimistic, { revalidate: false });
    setSavingKey(key);
    try {
      const result = await apiRequest<{ preferences: PreferencesDTO }>("/api/rider-compat/rider/preferences", {
        method: "PATCH",
        body: JSON.stringify({ [key]: value }),
      });
      await mutate({ ...optimistic, preferences: result.preferences }, { revalidate: false });
    } catch (requestError) {
      const err = requestError as ApiRequestError;
      toast({ tone: "error", title: "Couldn't save that setting", message: err.message });
      await mutate();
    } finally {
      setSavingKey(null);
    }
  };

  const signOut = async () => {
    if (signingOut) return;
    setSigningOut(true);
    try {
      await apiRequest("/api/rider-compat/rider/auth/signout", { method: "POST" });
      clearSessionToken();
      router.replace("/rider/");
    } catch (requestError) {
      const err = requestError as ApiRequestError;
      toast({ tone: "error", title: "Couldn't sign out", message: err.message });
      setSigningOut(false);
      setConfirmSignOut(false);
    }
  };

  return (
    <>
      <PageHeader title="Profile" subtitle="Account, documents and preferences" />

      {isLoading && !data ? (
        <div className="space-y-4 px-5 pt-5">
          <Skeleton className="h-32 rounded-[1.75rem]" />
          <Skeleton className="h-52 rounded-[1.75rem]" />
          <Skeleton className="h-40 rounded-[1.75rem]" />
          <Skeleton className="h-72 rounded-[1.75rem]" />
        </div>
      ) : error && !data ? (
        <ErrorState
          title="We couldn't load your profile"
          description={(error as ApiRequestError).message}
          onRetry={() => void mutate()}
        />
      ) : data ? (
        <div className="space-y-6 px-5 pt-5">
          {/* Identity */}
          <Card className="animate-fade-up">
            <div className="flex items-center gap-4">
              <Avatar name={data.rider.fullName} size="lg" />
              <div className="min-w-0 flex-1">
                <h2 className="truncate text-[1.15rem] font-extrabold leading-tight tracking-tight text-ink">
                  {data.rider.fullName}
                </h2>
                <p className="mt-1 flex flex-wrap items-center gap-2">
                  {data.rider.isVerified ? (
                    <StatusPill tone="success">
                      <Icon name="shield" className="h-3 w-3" />
                      Verified partner
                    </StatusPill>
                  ) : (
                    <StatusPill tone="warn">Verification pending</StatusPill>
                  )}
                  <span className="tnum inline-flex items-center gap-1 text-[0.78rem] font-semibold text-ink-soft">
                    <Icon name="star" className="h-3.5 w-3.5 text-accent" />
                    {data.rider.rating.toFixed(2)}
                    <span className="font-normal text-ink-muted">
                      ({data.rider.ratingCount.toLocaleString("en-IN")})
                    </span>
                  </span>
                </p>
              </div>
            </div>
            <div className="mt-4 grid grid-cols-3 gap-2 border-t border-line/80 pt-4">
              <Fact
                label="Deliveries"
                value={(state?.stats.lifetime.deliveries ?? 0).toLocaleString("en-IN")}
              />
              <Fact
                label="Partner since"
                value={formatDay(data.rider.memberSince)}
              />
              <Fact label="Account" value={data.rider.accountStatus === "active" ? "Active" : "Under review"} />
            </div>
          </Card>

          {/* Account details */}
          <section>
            <SectionHeading title="Account details" />
            <Card className="divide-y divide-line/70 p-0">
              <DetailRow icon="phone" label="Mobile number" value={data.rider.phoneFormatted} />
              <DetailRow
                icon="pin"
                label="Service zone"
                value={`${data.rider.zone}, ${data.rider.city}`}
              />
              <DetailRow
                icon="bike"
                label="Vehicle"
                value={`${VEHICLE_LABELS[data.rider.vehicleType] ?? data.rider.vehicleType} · ${data.rider.vehicleNumber}`}
              />
              <DetailRow
                icon="crosshair"
                label="Location access"
                value={
                  geo.status === "granted"
                    ? "Live location on"
                    : geo.status === "denied"
                      ? "Blocked in browser settings"
                      : "Not available on this device"
                }
                tone={geo.status === "granted" ? "success" : "warn"}
              />
            </Card>
          </section>

          {/* Documents */}
          <section>
            <SectionHeading title="Documents & verification" />
            <Card className="divide-y divide-line/70 p-0">
              {[
                { kind: "PROFILE_PHOTO", label: "Profile photo", accept: "image/*" },
                { kind: "AADHAAR", label: "Aadhaar card", accept: "image/*,application/pdf" },
                { kind: "PAN", label: "PAN card", accept: "image/*,application/pdf" },
                { kind: "DRIVING_LICENSE", label: "Driving licence", accept: "image/*,application/pdf" },
                { kind: "VEHICLE_RC", label: "Vehicle RC", accept: "image/*,application/pdf" },
                { kind: "BANK_PROOF", label: "Bank proof", accept: "image/*,application/pdf" },
              ].map((option) => {
                const document = data.documents.find((item) => item.kind === option.kind);
                const status = String(document?.status ?? "").toLowerCase();
                const verified = status === "verified";
                const rejected = status === "rejected";
                const statusLabel = verified ? "Verified" : rejected ? "Rejected" : document ? "Pending" : "Not uploaded";
                return (
                  <div key={option.kind} className="flex items-center gap-3 p-4">
                    <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-brand-tint text-brand">
                      <Icon name="receipt" className="h-4 w-4" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="text-[0.88rem] font-semibold text-ink">{option.label}</p>
                      {document?.note ? <p className="mt-0.5 text-[0.76rem] leading-snug text-ink-soft">{document.note}</p> : null}
                      <div className="mt-1"><StatusPill tone={verified ? "success" : "warn"}>{statusLabel}</StatusPill></div>
                    </div>
                    <label className={`shrink-0 cursor-pointer rounded-xl border border-line px-3 py-2 text-[0.76rem] font-semibold text-ink ${uploadingKind ? "pointer-events-none opacity-50" : ""}`}>
                      {uploadingKind === option.kind ? "Uploading…" : document ? "Replace" : "Upload"}
                      <input
                        type="file"
                        className="sr-only"
                        accept={option.accept}
                        capture={option.kind === "PROFILE_PHOTO" ? "user" : undefined}
                        disabled={uploadingKind !== null}
                        onChange={(event) => {
                          const file = event.currentTarget.files?.[0];
                          event.currentTarget.value = "";
                          if (file) void uploadDocumentFile(option.kind, file);
                        }}
                      />
                    </label>
                  </div>
                );
              })}
            </Card>
            <p className="mt-2 px-1 text-[0.72rem] leading-snug text-ink-muted">
              Images and PDFs up to 6 MB are accepted. Sensitive identifiers are masked. Savour only stores what is needed to verify you and pay you.
            </p>
          </section>
          {/* Preferences */}
          <section>
            <SectionHeading title="Notifications & app preferences" />
            <Card className="divide-y divide-line/70 p-0">
              {PREFERENCE_ROWS.map((row) => (
                <div key={row.key} className="flex items-start justify-between gap-3 p-4">
                  <div className="min-w-0 flex-1">
                    <p className="text-[0.88rem] font-semibold text-ink">{row.label}</p>
                    <p className="mt-0.5 text-[0.76rem] leading-snug text-ink-soft">{row.description}</p>
                  </div>
                  <Toggle
                    checked={Boolean(data.preferences[row.key])}
                    onChange={(next) => void updatePreference(row.key, next)}
                    label={row.label}
                    busy={savingKey === row.key}
                  />
                </div>
              ))}
            </Card>

            <Card className="mt-3">
              <p className="text-[0.88rem] font-semibold text-ink">Navigation app</p>
              <p className="mt-0.5 text-[0.76rem] leading-snug text-ink-soft">
                Used when you tap Navigate during a delivery.
              </p>
              <SegmentedControl
                className="mt-3 w-full"
                size="sm"
                value={data.preferences.navApp === "apple" ? "apple" : data.preferences.navApp === "inapp" ? "inapp" : "google"}
                onChange={(value) => void updatePreference("navApp", value)}
                options={[
                  { value: "google", label: "Google Maps" },
                  { value: "apple", label: "Apple Maps" },
                  { value: "inapp", label: "In-app map" },
                ]}
              />
            </Card>
          </section>

          {/* Help & legal */}
          <section>
            <SectionHeading title="Help & legal" />
            <Card className="divide-y divide-line/70 p-0">
              <LinkRow icon="headset" label="Help & support" href="/rider/" />
              <LinkRow icon="message" label="Notifications" href="/rider/" />
              <LinkRow icon="lock" label="Privacy policy" href="/profile/privacy" />
              <LinkRow icon="receipt" label="Terms & conditions" href="/profile/terms" />
            </Card>
          </section>

          <Button variant="secondary" fullWidth onClick={() => setConfirmSignOut(true)} className="mb-4 text-danger">
            <Icon name="logout" className="h-4 w-4" />
            Sign out
          </Button>

          <p className="pb-4 text-center text-[0.7rem] text-ink-muted">
            Savour Rider · v1.0.0 · {data.rider.city}
          </p>
        </div>
      ) : null}

      <ConfirmDialog
        open={confirmSignOut}
        title="Sign out of Savour Rider?"
        description="You'll need your mobile number and PIN to sign back in. Any active delivery stays assigned to you."
        confirmLabel={signingOut ? "Signing out…" : "Sign out"}
        cancelLabel="Stay signed in"
        tone="danger"
        loading={signingOut}
        onConfirm={() => void signOut()}
        onCancel={() => setConfirmSignOut(false)}
      />
    </>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="text-[0.62rem] font-bold uppercase tracking-[0.12em] text-ink-muted">{label}</p>
      <p className="tnum mt-1 text-[0.86rem] font-bold text-ink">{value}</p>
    </div>
  );
}

function DetailRow({
  icon,
  label,
  value,
  tone,
}: {
  icon: IconName;
  label: string;
  value: string;
  tone?: "success" | "warn";
}) {
  return (
    <div className="flex items-start gap-3 p-4">
      <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-canvas-deep text-ink-soft">
        <Icon name={icon} className="h-4 w-4" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-[0.68rem] font-bold uppercase tracking-[0.12em] text-ink-muted">{label}</p>
        <p
          className={`mt-0.5 text-[0.88rem] font-semibold leading-snug ${
            tone === "warn" ? "text-warn" : "text-ink"
          }`}
        >
          {value}
        </p>
      </div>
    </div>
  );
}

function LinkRow({ icon, label, href }: { icon: IconName; label: string; href: string }) {
  return (
    <Link href={href} className="flex items-center gap-3 p-4 transition active:bg-surface-muted">
      <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-canvas-deep text-ink-soft">
        <Icon name={icon} className="h-4 w-4" />
      </span>
      <span className="flex-1 text-[0.88rem] font-semibold text-ink">{label}</span>
      <Icon name="chevronRight" className="h-4 w-4 text-ink-muted" />
    </Link>
  );
}
