// @ts-nocheck
import React, { useCallback, useState } from "react";
import { ActivityIndicator, Dimensions, Platform, ScrollView, Text, View } from "react-native";
import {
  apiRequest,
  acceptOffer,
  declineOffer,
  getRiderState,
  sendLocation,
} from "../api-adapter";
import {
  Avatar,
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  ProgressBar,
  SectionHeading,
  Skeleton,
  StatusPill,
  Toggle,
  ToastProvider,
  useToast,
} from "../ui-redesign";
import { c, r, t } from "../theme-redesign";
import { formatKm, formatMinutes, formatPaise } from "../lib/format-redesign";

const { width: SCREEN_WIDTH } = Dimensions.get("window");
const IS_TABLET = SCREEN_WIDTH > 760;

function greetingForNow(): string {
  const hour = new Date().toLocaleString("en-GB", {
    hour: "2-digit",
    hour12: false,
    timeZone: "Asia/Kolkata",
  });
  const h = Number(hour);
  if (h < 5) return "Working late";
  if (h < 12) return "Good morning";
  if (h < 17) return "Good afternoon";
  return "Good evening";
}

export function HomeScreen({
  onToggle,
  onOpenDelivery,
  onOpenCash,
  onSignOut,
}: {
  onToggle: (on: boolean) => void;
  onOpenDelivery: (id: string) => void;
  onOpenCash: () => void;
  onSignOut: () => void;
}) {
  const [state, setState] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [toggling, setToggling] = useState(false);
  const [confirmOffline, setConfirmOffline] = useState(false);
  const toast = useToast();

  const load = useCallback(async () => {
    setIsLoading(true);
    setError("");
    try {
      const data = await getRiderState();
      setState(data);
    } catch (e: any) {
      setError(e?.message ?? "Unable to load dashboard");
    } finally {
      setIsLoading(false);
    }
  }, []);

  const applyAvailability = useCallback(
    async (online: boolean) => {
      setToggling(true);
      try {
        await onToggle(online);
        await load();
        toast({
          tone: "success",
          title: online ? "You're online" : "You're offline",
          message: online
            ? "We'll send delivery requests as soon as one is available near you."
            : "You won't receive delivery requests until you go back online.",
        });
      } catch (e: any) {
        toast({
          tone: "error",
          title: online ? "Couldn't go online" : "Couldn't go offline",
          message: e?.message ?? "Try again.",
        });
      } finally {
        setToggling(false);
        setConfirmOffline(false);
      }
    },
    [onToggle, load, toast],
  );

  const handleToggle = useCallback(
    (next: boolean) => {
      if (next) {
        void applyAvailability(true);
      } else {
        setConfirmOffline(true);
      }
    },
    [applyAvailability],
  );

  if (isLoading && !state) return <HomeSkeleton />;
  if (error && !state) {
    return (
      <ScrollView contentContainerStyle={styles.screen}>
        <ErrorState
          title="We couldn't load your dashboard"
          description={error}
          onRetry={load}
        />
      </ScrollView>
    );
  }
  if (!state) return <HomeSkeleton />;

  const { rider, stats, activeOrder, geo } = state;
  const firstName = rider.fullName.split(" ")[0] ?? rider.fullName;
  const isOnline = rider.isOnline;

  return (
    <ToastProvider>
      <ScrollView
        contentContainerStyle={styles.screen}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.headerRow}>
          <Avatar name={rider.fullName} size="lg" />
          <View style={styles.headerInfo}>
            <Text style={styles.headerTitle}>
              Savour <Text style={styles.headerSub}>Partner</Text>
            </Text>
            <Text style={styles.headerGreeting}>{greetingForNow()}, {firstName}</Text>
          </View>
          <View style={styles.headerRight}>
            <StatusPill tone={isOnline ? "brand" : "neutral"}>
              {isOnline ? "Online" : "Offline"}
            </StatusPill>
          </View>
        </View>

        {activeOrder ? (
          <ActiveDeliveryCard order={activeOrder} onRefresh={load} />
        ) : (
          <AvailabilityCard
            rider={rider}
            isOnline={isOnline}
            toggling={toggling}
            onToggle={handleToggle}
          />
        )}

        <EarningsCard stats={stats} />

        <View style={styles.sectionRow}>
          <SectionHeading title="Your performance" />
          <Text style={styles.linkText}>History</Text>
        </View>
        <PerformanceCard stats={stats} />

        <View style={styles.sectionRow}>
          <SectionHeading title="Quick actions" />
        </View>
        <QuickActions onOpenCash={onOpenCash} />

        <View style={styles.safetyNote}>
          <Text style={styles.safetyText}>
            Ride safe. Pull over and stop before accepting a request, calling a customer or updating a delivery.
          </Text>
        </View>

        <ConfirmDialog
          open={confirmOffline}
          title="Go offline?"
          description="You'll stop receiving new delivery requests until you go back online. Any delivery you're already on must be completed first."
          confirmLabel={toggling ? "Going offline…" : "Go offline"}
          cancelLabel="Stay online"
          loading={toggling}
          onConfirm={() => void applyAvailability(false)}
          onCancel={() => setConfirmOffline(false)}
        />
      </ScrollView>
    </ToastProvider>
  );
}

function HomeSkeleton() {
  return (
    <ScrollView contentContainerStyle={styles.screen} showsVerticalScrollIndicator={false}>
      <View style={styles.headerSkeleton} />
      <Skeleton style={[styles.skeletonBlock, { height: 150, marginTop: 20 }]} />
      <Skeleton style={[styles.skeletonBlock, { height: 120, marginTop: 16 }]} />
      <Skeleton style={[styles.skeletonBlock, { height: 200, marginTop: 16 }]} />
      <Skeleton style={[styles.skeletonBlock, { height: 160, marginTop: 16 }]} />
    </ScrollView>
  );
}

function AvailabilityCard({
  rider,
  isOnline,
  toggling,
  onToggle,
}: {
  rider: any;
  isOnline: boolean;
  toggling: boolean;
  onToggle: (next: boolean) => void;
}) {
  if (isOnline) {
    return (
      <Card style={[styles.availabilityCard, styles.onlineCard]}>
        <View style={styles.cardRow}>
          <View style={styles.cardText}>
            <View style={styles.availabilityHeader}>
              <View style={styles.liveDot} />
              <Text style={styles.availabilityLabel}>Availability</Text>
            </View>
            <Text style={styles.availabilityStatus}>You're online</Text>
            <Text style={styles.availabilityDesc}>
              Looking for deliveries near {rider.zone}. Requests arrive automatically — keep the app open.
            </Text>
          </View>
          <Toggle checked onChange={onToggle} label="Go offline" size="lg" busy={toggling} />
        </View>
        <View style={styles.chipsRow}>
          <StatusPill tone="brand" dot>Live location on</StatusPill>
          <StatusPill tone="neutral">Connected</StatusPill>
          <StatusPill tone="brand">Accepting deliveries</StatusPill>
        </View>
      </Card>
    );
  }

  return (
    <Card style={styles.availabilityCard}>
      <View style={styles.cardRow}>
        <View style={styles.cardText}>
          <View style={styles.availabilityHeader}>
            <View style={[styles.liveDot, { backgroundColor: c.inkSoft }]} />
            <Text style={styles.availabilityLabel}>Availability</Text>
          </View>
          <Text style={styles.availabilityStatus}>You're offline</Text>
          <Text style={styles.availabilityDesc}>
            Go online to receive delivery requests in {rider.zone}. Take a break whenever you need one.
          </Text>
        </View>
        <Toggle checked={false} onChange={onToggle} label="Go online" size="lg" busy={toggling} />
      </View>
      <View style={styles.chipsRow}>
        <StatusPill tone="neutral">Not receiving orders</StatusPill>
        <StatusPill tone="neutral">Location not shared</StatusPill>
      </View>
    </Card>
  );
}

function ActiveDeliveryCard({ order }: { order: any }) {
  const progress = order.progress ?? 0;
  return (
    <Card style={[styles.availabilityCard, styles.activeCard]}>
      <View style={styles.cardRow}>
        <StatusPill tone="brand" dot>On delivery</StatusPill>
        <Text style={styles.orderCode}>#{order.code}</Text>
      </View>

      <View style={styles.activeInfo}>
        <Text style={styles.activeRestaurant}>{order.restaurant?.name}</Text>
        <Text style={styles.activeRoute}>
          {order.restaurant?.area}
          <Text style={styles.routeArrow}> → </Text>
          {order.customer?.area}
        </Text>
      </View>

      <View style={styles.activeProgress}>
        <View style={styles.progressLabelRow}>
          <Text style={styles.progressLabel}>Head to the restaurant</Text>
          <Text style={styles.progressPct}>{Math.round(progress * 100)}%</Text>
        </View>
        <ProgressBar value={progress} />
      </View>

      <View style={styles.activeChips}>
        <StatusPill tone="neutral">ETA {formatMinutes(order.etaMinutes ?? 30)}</StatusPill>
        <StatusPill tone="neutral">{formatKm(order.deliveryDistanceKm ?? 0)}</StatusPill>
        {order.payment?.method === "cod" && (
          <StatusPill tone="warn">Collect {formatPaise(order.payment.codPaise ?? 0)}</StatusPill>
        )}
      </View>

      <Button
        variant="primary"
        size="lg"
        fullWidth
        style={styles.activeButton}
        onPress={() => void onOpenDelivery(order.id)}
      >
        Continue delivery
      </Button>

      <Text style={styles.activeNote}>
        Next: Pick up the order · Accepted just now
      </Text>
    </Card>
  );
}

function EarningsCard({ stats }: { stats: any }) {
  return (
    <Card style={styles.earningsCard}>
      <View style={styles.earningsHeader}>
        <View>
          <Text style={styles.earningsLabel}>Today's earnings</Text>
          <Text style={styles.earningsAmount}>{formatPaise(stats.today?.earningsPaise ?? 0)}</Text>
          <Text style={styles.earningsSub}>
            {stats.today?.deliveries ?? 0} deliveries · online
          </Text>
        </View>
      </View>

      <View style={styles.earningsGrid}>
        <MiniStat label="This week" value={formatPaise(stats.week?.earningsPaise ?? 0)} />
        <MiniStat label="Week jobs" value={String(stats.week?.deliveries ?? 0)} />
        <MiniStat label="Available" value={formatPaise(stats.availablePaise ?? 0)} />
      </View>

      <View style={styles.earningsWeek}>
        <View style={styles.weekHeader}>
          <Text style={styles.weekLabel}>Last 7 days</Text>
          <Text style={styles.weekTotal}>{formatPaise(0)}</Text>
        </View>
        <View style={styles.barContainer}>
          {[1, 2, 3, 4, 5, 6, 7].map((i) => (
            <View key={i} style={styles.bar} />
          ))}
        </View>
      </View>
    </Card>
  );
}

function PerformanceCard({ stats }: { stats: any }) {
  const rate = (v: number | null) => (v == null ? "—" : `${v}%`);
  return (
    <View style={styles.grid2}>
      <StatTile icon="📦" label="Total deliveries" value={String(stats.lifetime?.deliveries ?? 0)} hint="All time on Savour" />
      <StatTile icon="⭐" label="Rating" value={stats.lifetime?.rating?.toFixed(2) ?? "4.80"} hint={`${stats.lifetime?.ratingCount ?? 0} customer ratings`} />
      <StatTile icon="✅" label="Acceptance" value={rate(stats.acceptanceRate)} hint={stats.acceptanceRate == null ? "No requests yet" : "Last 30 days"} />
      <StatTile icon="⏱" label="On-time" value={rate(stats.onTimeRate)} hint={stats.onTimeRate == null ? "No deliveries yet" : "Last 30 days"} />
    </View>
  );
}

function QuickActions({ onOpenCash }: { onOpenCash: () => void }) {
  const actions = [
    { label: "Earnings", icon: "💰", tone: "bg-brand-tint text-brand" },
    { label: "Cash", icon: "💵", tone: "bg-warn-soft text-warn" },
    { label: "History", icon: "🧾", tone: "bg-warn-soft text-warn" },
    { label: "Support", icon: "🎧", tone: "bg-info-soft text-info" },
    { label: "Profile", icon: "👤", tone: "bg-canvas-deep text-ink-soft" },
  ];
  return (
    <View style={styles.grid4}>
      {actions.map((a) => (
        <TouchableOpacity
          key={a.label}
          style={[styles.actionTile, { backgroundColor: a.tone.includes("brand") ? c.brandTint : a.tone.includes("warn") ? c.warnSoft : a.tone.includes("info") ? c.infoSoft : c.canvasDeep }]}
          onPress={a.label === "Cash" ? onOpenCash : undefined}
        >
          <View style={styles.actionIcon}>{a.icon}</View>
          <Text style={styles.actionLabel}>{a.label}</Text>
        </TouchableOpacity>
      ))}
    </View>
  );
}

function StatTile({ icon, label, value, hint }: { icon: string; label: string; value: string; hint?: string }) {
  return (
    <View style={styles.statTile}>
      <View style={styles.statIcon}>{icon}</View>
      <Text style={styles.statLabel}>{label}</Text>
      <Text style={styles.statValue}>{value}</Text>
      {hint && <Text style={styles.statHint}>{hint}</Text>}
    </View>
  );
}

function MiniStat({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.miniStat}>
      <Text style={styles.miniStatLabel}>{label}</Text>
      <Text style={styles.miniStatValue}>{value}</Text>
    </View>
  );
}

const styles = {
  screen: { flex: 1, backgroundColor: c.canvas, paddingHorizontal: 16, paddingBottom: 20 },
  headerRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginTop: Platform.OS === "ios" ? 10 : 0,
    marginBottom: 16,
    paddingHorizontal: 4,
  },
  headerInfo: { flex: 1, minWidth: 0 },
  headerTitle: { fontSize: 18, fontWeight: "800", color: c.ink },
  headerSub: { fontSize: 10, fontWeight: "700", color: c.inkSoft, textTransform: "uppercase", letterSpacing: 1 },
  headerGreeting: { fontSize: 13, color: c.inkSoft, marginTop: 2 },
  headerRight: { alignItems: "flex-end" },
  sectionRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginTop: 20,
    marginBottom: 10,
    paddingHorizontal: 4,
  },
  linkText: { fontSize: 13, fontWeight: "600", color: c.brand },
  linkText: { fontSize: 13, fontWeight: "600", color: c.brand },
  safetyNote: { marginTop: 16, paddingHorizontal: 4 },
  safetyText: {
    fontSize: 12,
    color: c.inkSoft,
    lineHeight: 18,
    backgroundColor: c.canvasDeep,
    padding: 12,
    borderRadius: 12,
  },
  skeletonBlock: { backgroundColor: c.canvasDeep, borderRadius: 20, marginHorizontal: 4 },
  headerSkeleton: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    marginTop: 40,
    marginBottom: 20,
    paddingHorizontal: 4,
  },
  availabilityCard: {
    marginBottom: 16,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: c.lineStrong,
    backgroundColor: c.surface,
    overflow: "hidden",
  },
  onlineCard: {
    backgroundColor: c.brand,
    borderColor: c.brand,
  },
  cardRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    gap: 12,
  },
  cardText: { flex: 1, minWidth: 0 },
  availabilityHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginBottom: 4,
  },
  liveDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: c.white,
    animate: "pulse",
  },
  availabilityLabel: { fontSize: 11, fontWeight: "700", color: c.inkSoft, textTransform: "uppercase", letterSpacing: 0.5 },
  availabilityStatus: {
    fontSize: 20,
    fontWeight: "800",
    color: c.white,
    marginTop: 2,
    lineHeight: 24,
  },
  availabilityDesc: { fontSize: 13, color: "rgba(255,255,255,0.8)", marginTop: 4, lineHeight: 18 },
  chipsRow: { flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 10 },
  activeCard: {
    backgroundColor: "rgba(14, 74, 58, 0.95)",
    borderColor: c.brand,
  },
  orderCode: { fontSize: 12, fontWeight: "700", color: c.inkMuted },
  activeInfo: { marginTop: 4, marginBottom: 8 },
  activeRestaurant: { fontSize: 15, fontWeight: "700", color: c.white },
  activeRoute: {
    fontSize: 13,
    color: "rgba(255,255,255,0.85)",
    marginTop: 2,
    flexDirection: "row",
    alignItems: "center",
  },
  routeArrow: { marginHorizontal: 4, color: "rgba(255,255,255,0.5)" },
  activeProgress: { marginTop: 10 },
  progressLabelRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    marginBottom: 8,
  },
  progressLabel: { fontSize: 12, fontWeight: "600", color: c.white },
  progressPct: { fontSize: 12, fontWeight: "700", color: c.brandSoft },
  activeChips: { flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 10 },
  activeButton: { marginTop: 16 },
  activeNote: { fontSize: 12, color: "rgba(255,255,255,0.7)", marginTop: 8, lineHeight: 18 },
  earningsCard: { marginBottom: 16 },
  earningsHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 12,
  },
  earningsLabel: { fontSize: 11, fontWeight: "700", color: c.inkSoft, textTransform: "uppercase", letterSpacing: 0.5 },
  earningsAmount: { fontSize: 26, fontWeight: "800", color: c.ink, marginTop: 2 },
  earningsSub: { fontSize: 13, color: c.inkSoft, marginTop: 4 },
  earningsGrid: { flexDirection: "row", gap: 8 },
  earningsWeek: { marginTop: 14, borderTopWidth: 1, borderTopColor: c.lineStrong, paddingTop: 10 },
  weekHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    marginBottom: 8,
  },
  weekLabel: { fontSize: 11, fontWeight: "700", color: c.inkSoft, textTransform: "uppercase", letterSpacing: 0.5 },
  weekTotal: { fontSize: 13, fontWeight: "700", color: c.ink },
  barContainer: { flexDirection: "row", gap: 4 },
  bar: { flex: 1, backgroundColor: c.brandTint, borderRadius: 4, height: 24 },
  grid2: {
    flexDirection: "row",
    gap: 8,
    marginBottom: 16,
  },
  grid4: {
    flexDirection: "row",
    gap: 8,
  },
  actionTile: {
    flex: 1,
    alignItems: "center",
    paddingVertical: 14,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: c.line,
    backgroundColor: c.surface,
  },
  actionIcon: { marginBottom: 6 },
  actionLabel: { fontSize: 12, fontWeight: "600", color: c.ink },
  statTile: {
    flex: 1,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: c.lineStrong,
    backgroundColor: c.surface,
    padding: 14,
  },
  statIcon: { marginBottom: 8 },
  statLabel: { fontSize: 10, fontWeight: "700", color: c.inkSoft, textTransform: "uppercase", letterSpacing: 0.5 },
  statValue: { fontSize: 16, fontWeight: "800", color: c.ink, marginTop: 4 },
  statHint: { fontSize: 11, color: c.inkMuted, marginTop: 2, lineHeight: 16 },
  miniStat: { gap: 2 },
  miniStatLabel: { fontSize: 10, fontWeight: "700", color: c.inkSoft, textTransform: "uppercase", letterSpacing: 0.5 },
  miniStatValue: { fontSize: 14, fontWeight: "800", color: c.ink },
};
