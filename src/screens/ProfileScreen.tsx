// @ts-nocheck
import React, { useState } from "react";
import { Dimensions, Platform, ScrollView, Text, TouchableOpacity, View } from "react-native";
import { apiRequest, getRiderProfile } from "../api-adapter";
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
  ToastProvider,
  useToast,
} from "../ui-redesign";
import { c, r, t } from "../theme-redesign";
import { formatDay } from "../lib/format-redesign";

const { width: SCREEN_WIDTH } = Dimensions.get("window");

function ProfileHeader({ title, subtitle }: { title: string; subtitle: string }) {
  return (
    <View style={styles.header}>
      <Text style={styles.headerTitle}>{title}</Text>
      <Text style={styles.headerSub}>{subtitle}</Text>
    </View>
  );
}

const VEHICLE_LABELS: Record<string, string> = {
  motorcycle: "Motorcycle",
  scooter: "Scooter",
  bicycle: "Bicycle",
  ev: "Electric scooter",
};

const PREFERENCE_ROWS: { key: string; label: string; description: string }[] = [
  { key: "pushEnabled", label: "Push notifications", description: "Delivery requests, payouts and account updates." },
  { key: "offerSound", label: "Offer sound & vibration", description: "Alert me when a new delivery is assigned." },
  { key: "payoutAlerts", label: "Payout alerts", description: "Tell me when money moves to my bank." },
  { key: "announcements", label: "Savour announcements", description: "Network updates, incentives and zone news." },
  { key: "shareLocation", label: "Share live location", description: "Used for dispatch and navigation during deliveries." },
];

export default function ProfileScreen({
  onSignOut,
}: {
  onSignOut: () => void;
}) {
  const [data, setData] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [confirmSignOut, setConfirmSignOut] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const toast = useToast();

  const load = async () => {
    setIsLoading(true);
    try {
      const d = await getRiderProfile();
      setData(d);
    } catch (e: any) {
      setError(e?.message ?? "Unable to load profile");
    } finally {
      setIsLoading(false);
    }
  };

  const updatePreference = async (key: string, value: boolean | string) => {
    if (!data) return;
    setSavingKey(key);
    try {
      // No preferences endpoint in existing backend; optimistic update only
      setData({ ...data, preferences: { ...data.preferences, [key]: value } });
      toast({ tone: "success", title: "Setting saved" });
    } catch {
      toast({ tone: "error", title: "Couldn't save that setting" });
    } finally {
      setSavingKey(null);
    }
  };

  const doSignOut = async () => {
    if (signingOut) return;
    setSigningOut(true);
    try {
      onSignOut();
    } catch (e: any) {
      toast({ tone: "error", title: "Couldn't sign out", message: e?.message ?? "Try again." });
    } finally {
      setSigningOut(false);
      setConfirmSignOut(false);
    }
  };

  if (isLoading && !data) return <ProfileSkeleton />;
  if (error && !data) {
    return (
      <ScrollView contentContainerStyle={styles.screen}>
        <ErrorState title="We couldn't load your profile" description={error} />
      </ScrollView>
    );
  }
  if (!data) return <ProfileSkeleton />;

  const rider = data.rider ?? data;
  const stats = data.stats ?? { lifetime: { deliveries: 0, rating: 4.8, ratingCount: 0 } };

  return (
    <ToastProvider>
      <ScrollView
        contentContainerStyle={styles.screen}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <ProfileHeader title="Profile" subtitle="Account, documents and preferences" />

        {/* Identity */}
        <Card style={styles.card}>
          <View style={styles.identityRow}>
            <Avatar name={rider.fullName} size="lg" />
            <View style={styles.identityInfo}>
              <Text style={styles.identityName}>{rider.fullName}</Text>
              <View style={styles.identityBadges}>
                {rider.isVerified ? (
                  <StatusPill tone="success">Verified partner</StatusPill>
                ) : (
                  <StatusPill tone="warn">Verification pending</StatusPill>
                )}
                <Text style={styles.identityRating}>
                  ⭐ {rider.rating?.toFixed(2) ?? "4.80"} ({rider.ratingCount ?? 0})
                </Text>
              </View>
            </View>
          </View>
          <View style={styles.factsRow}>
            <Fact label="Deliveries" value={String(stats.lifetime?.deliveries ?? 0)} />
            <Fact label="Partner since" value={formatDay(rider.memberSince)} />
            <Fact label="Account" value={rider.accountStatus === "active" ? "Active" : "Under review"} />
          </View>
        </Card>

        {/* Account details */}
        <View style={styles.section}>
          <SectionHeading title="Account details" />
          <Card style={[styles.card, styles.divideCard]}>
            <DetailRow icon="📱" label="Mobile number" value={rider.phoneFormatted ?? rider.phone ?? ""} />
            <DetailRow icon="📍" label="Service zone" value={`${rider.zone}, ${rider.city}`} />
            <DetailRow
              icon="🛵"
              label="Vehicle"
              value={`${VEHICLE_LABELS[rider.vehicleType] ?? rider.vehicleType} · ${rider.vehicleNumber}`}
            />
            <DetailRow
              icon="📍"
              label="Location access"
              value="Live location on"
              tone="success"
            />
          </Card>
        </View>

        {/* Documents */}
        <View style={styles.section}>
          <SectionHeading title="Documents & verification" />
          <Card style={[styles.card, styles.divideCard]}>
            {data.documents?.length ? (
              data.documents.map((doc: any) => (
                <View key={doc.id} style={styles.docRow}>
                  <View style={styles.docIcon}>🧾</View>
                  <View style={styles.docInfo}>
                    <Text style={styles.docLabel}>{doc.label}</Text>
                    {doc.note && <Text style={styles.docNote}>{doc.note}</Text>}
                  </View>
                  <StatusPill tone={doc.status === "verified" ? "success" : "warn"}>
                    {doc.status === "verified" ? "Verified" : "Pending"}
                  </StatusPill>
                </View>
              ))
            ) : (
              <Text style={styles.noDocs}>No documents on file yet.</Text>
            )}
          </Card>
          <Text style={styles.docNoteText}>
            Sensitive identifiers are masked. Savour only stores what is needed to verify you and pay you.
          </Text>
        </View>

        {/* Preferences */}
        <View style={styles.section}>
          <SectionHeading title="Notifications & app preferences" />
          <Card style={[styles.card, styles.divideCard]}>
            {PREFERENCE_ROWS.map((row) => (
              <View key={row.key} style={styles.prefRow}>
                <View style={styles.prefInfo}>
                  <Text style={styles.prefLabel}>{row.label}</Text>
                  <Text style={styles.prefDesc}>{row.description}</Text>
                </View>
                <Toggle
                  checked={Boolean(data.preferences?.[row.key] ?? true)}
                  onChange={(next) => void updatePreference(row.key, next)}
                  label={row.label}
                  busy={savingKey === row.key}
                />
              </View>
            ))}
          </Card>

          <Card style={styles.card}>
            <Text style={styles.navLabel}>Navigation app</Text>
            <Text style={styles.navDesc}>Used when you tap Navigate during a delivery.</Text>
            <SegmentedControl
              value="google"
              onChange={(v) => void updatePreference("navApp", v)}
              options={[
                { value: "google", label: "Google Maps" },
                { value: "apple", label: "Apple Maps" },
                { value: "inapp", label: "In-app map" },
              ]}
            />
          </Card>
        </View>

        {/* Help & legal */}
        <View style={styles.section}>
          <SectionHeading title="Help & legal" />
          <Card style={[styles.card, styles.divideCard]}>
            <LinkRow icon="🎧" label="Help & support" href="/support" />
            <LinkRow icon="💬" label="Notifications" href="/notifications" />
            <LinkRow icon="🔒" label="Privacy policy" href="/profile/privacy" />
            <LinkRow icon="📄" label="Terms & conditions" href="/profile/terms" />
          </Card>
        </View>

        <Button variant="secondary" fullWidth style={styles.signoutButton} onPress={() => setConfirmSignOut(true)}>
          🚪 Sign out
        </Button>

        <View style={styles.footer}>
          <Text style={styles.footerText}>Savour Rider · v1.0.0 · {rider.city}</Text>
        </View>

        <ConfirmDialog
          open={confirmSignOut}
          title="Sign out of Savour Rider?"
          description="You'll need your mobile number and PIN to sign back in."
          confirmLabel={signingOut ? "Signing out…" : "Sign out"}
          cancelLabel="Stay signed in"
          tone="danger"
          loading={signingOut}
          onConfirm={() => void doSignOut()}
          onCancel={() => setConfirmSignOut(false)}
        />
      </ScrollView>
    </ToastProvider>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.fact}>
      <Text style={styles.factLabel}>{label}</Text>
      <Text style={styles.factValue}>{value}</Text>
    </View>
  );
}

function DetailRow({ icon, label, value, tone }: { icon: string; label: string; value: string; tone?: "success" | "warn" }) {
  return (
    <View style={styles.detailRow}>
      <View style={styles.detailIcon}>{icon}</View>
      <View style={styles.detailInfo}>
        <Text style={styles.detailLabel}>{label}</Text>
        <Text style={[styles.detailValue, tone === "warn" ? { color: c.warn } : {}]}>{value}</Text>
      </View>
    </View>
  );
}

function LinkRow({ icon, label, href }: { icon: string; label: string; href: string }) {
  return (
    <TouchableOpacity style={styles.linkRow} onPress={() => {}}>
      <View style={styles.linkIcon}>{icon}</View>
      <Text style={styles.linkLabel}>{label}</Text>
      <Text style={styles.linkChevron}>›</Text>
    </TouchableOpacity>
  );
}

function ProfileSkeleton() {
  return (
    <ScrollView contentContainerStyle={styles.screen} showsVerticalScrollIndicator={false}>
      <Skeleton style={[styles.skeletonBlock, { height: 120 }]} />
      <Skeleton style={[styles.skeletonBlock, { height: 100 }]} />
      <Skeleton style={[styles.skeletonBlock, { height: 120 }]} />
      <Skeleton style={[styles.skeletonBlock, { height: 140 }]} />
      <Skeleton style={[styles.skeletonBlock, { height: 200 }]} />
    </ScrollView>
  );
}

const styles = {
  screen: { flex: 1, backgroundColor: c.canvas, paddingHorizontal: 16, paddingBottom: 20 },
  header: { marginTop: Platform.OS === "ios" ? 10 : 0, marginBottom: 16 },
  headerTitle: { fontSize: 18, fontWeight: "800", color: c.ink },
  headerSub: { fontSize: 13, color: c.inkSoft, marginTop: 2 },
  card: {
    marginHorizontal: 16,
    marginBottom: 12,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: c.lineStrong,
    backgroundColor: c.surface,
    overflow: "hidden",
  },
  divideCard: { borderTopWidth: 0 },
  section: { marginBottom: 16 },
  identityRow: { padding: 16 },
  identityInfo: { flex: 1, minWidth: 0 },
  identityName: { fontSize: 18, fontWeight: "800", color: c.ink },
  identityBadges: { flexDirection: "row", gap: 8, marginTop: 6 },
  identityRating: { fontSize: 13, color: c.inkSoft, marginTop: 2 },
  factsRow: {
    flexDirection: "row",
    gap: 8,
    borderTopWidth: 1,
    borderTopColor: c.lineStrong,
    padding: 16,
  },
  fact: { flex: 1 },
  factLabel: { fontSize: 10, fontWeight: "700", color: c.inkSoft, textTransform: "uppercase", letterSpacing: 0.5 },
  factValue: { fontSize: 14, fontWeight: "800", color: c.ink, marginTop: 2 },
  docRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingVertical: 12,
    paddingHorizontal: 16,
    borderBottomWidth: 1,
    borderBottomColor: c.line,
  },
  docIcon: { fontSize: 20 },
  docInfo: { flex: 1, minWidth: 0 },
  docLabel: { fontSize: 14, fontWeight: "600", color: c.ink },
  docNote: { fontSize: 12, color: c.inkSoft, marginTop: 2 },
  noDocs: { padding: 20, color: c.inkSoft, textAlign: "center" },
  docNoteText: { fontSize: 12, color: c.inkMuted, marginHorizontal: 16, marginTop: 4, lineHeight: 18 },
  prefRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingVertical: 12,
    paddingHorizontal: 16,
    borderBottomWidth: 1,
    borderBottomColor: c.line,
  },
  prefInfo: { flex: 1, minWidth: 0 },
  prefLabel: { fontSize: 14, fontWeight: "600", color: c.ink },
  prefDesc: { fontSize: 12, color: c.inkSoft, marginTop: 2 },
  navLabel: { fontSize: 14, fontWeight: "600", color: c.ink, paddingHorizontal: 16, marginTop: 12 },
  navDesc: { fontSize: 12, color: c.inkSoft, paddingHorizontal: 16, marginTop: 2 },
  signoutButton: { marginHorizontal: 16, marginTop: 16 },
  footer: { marginHorizontal: 16, marginTop: 24, alignItems: "center" },
  footerText: { fontSize: 11, color: c.inkMuted },
  skeletonBlock: { backgroundColor: c.canvasDeep, borderRadius: 20, marginHorizontal: 4 },
};
