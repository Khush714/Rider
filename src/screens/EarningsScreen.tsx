// @ts-nocheck
import React, { useState } from "react";
import { Dimensions, Platform, ScrollView, Text, View } from "react-native";
import { apiRequest, getEarnings, requestPayout } from "../api-adapter";
import {
  BarChart,
  Button,
  Card,
  ConfirmDialog,
  ErrorState,
  SectionHeading,
  SegmentedControl,
  Skeleton,
  StatusPill,
  ToastProvider,
  useToast,
} from "../ui-redesign";
import { c, r, t } from "../theme-redesign";
import { formatDayTime, formatPaise } from "../lib/format-redesign";

const { width: SCREEN_WIDTH } = Dimensions.get("window");

function PageHeader({ title, subtitle }: { title: string; subtitle: string }) {
  return (
    <View style={styles.header}>
      <Text style={styles.headerTitle}>{title}</Text>
      <Text style={styles.headerSub}>{subtitle}</Text>
    </View>
  );
}

export default function EarningsScreen() {
  const [range, setRange] = useState<"week" | "month">("week");
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [payoutBusy, setPayoutBusy] = useState(false);
  const [data, setData] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const toast = useToast();

  const load = async () => {
    setIsLoading(true);
    try {
      const d = await getEarnings(range);
      setData(d);
    } catch (e: any) {
      setError(e?.message ?? "Unable to load earnings");
    } finally {
      setIsLoading(false);
    }
  };

  const requestPayoutAction = async () => {
    if (payoutBusy) return;
    setPayoutBusy(true);
    try {
      await requestPayout();
      toast({ tone: "success", title: "Payout requested" });
      setConfirmOpen(false);
      await load();
    } catch (e: any) {
      toast({ tone: "error", title: "Couldn't request payout", message: e?.message ?? "Try again." });
    } finally {
      setPayoutBusy(false);
    }
  };

  if (isLoading && !data) return <EarningsSkeleton />;
  if (error && !data) {
    return (
      <ScrollView contentContainerStyle={styles.screen}>
        <ErrorState title="We couldn't load your earnings" description={error} />
      </ScrollView>
    );
  }
  if (!data) return <EarningsSkeleton />;

  const summary = data.summary ?? {};
  const series = data.series ?? [];
  const payouts = data.payouts ?? [];
  const seriesTotal = series.reduce((sum: number, p: any) => sum + p.earningsPaise, 0);
  const availablePaise = summary.availablePaise ?? 0;
  const minPayoutPaise = data.minPayoutPaise ?? 10000;
  const pendingPayout = data.pendingPayout ?? null;
  const canRequestPayout = !pendingPayout && availablePaise >= minPayoutPaise;

  return (
    <ToastProvider>
      <ScrollView
        contentContainerStyle={styles.screen}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <PageHeader title="Earnings" subtitle="Every rupee you've earned on Savour" />

        {/* Balance */}
        <View style={styles.balanceCard}>
          <View style={styles.balanceRow}>
            <View>
              <Text style={styles.balanceLabel}>Available balance</Text>
              <Text style={styles.balanceAmount}>{formatPaise(availablePaise)}</Text>
              <Text style={styles.balanceSub}>
                {pendingPayout
                  ? "Your payout is being processed. It settles within 24 hours."
                  : availablePaise > 0
                  ? "Withdraw any time above ₹100. Settles to your bank within 24 hours."
                  : "Available balance grows with every completed delivery."}
              </Text>
            </View>
            <View style={styles.balanceIcon}>💰</View>
          </View>
          {pendingPayout ? (
            <View style={styles.pendingPayout}>
              <Text style={styles.pendingLabel}>Payout in progress</Text>
              <Text style={styles.pendingValue}>{formatPaise(pendingPayout.amountPaise)} · {pendingPayout.reference}</Text>
              <StatusPill tone="info">Processing</StatusPill>
            </View>
          ) : (
            <Button
              variant="secondary"
              size="md"
              fullWidth
              style={styles.payoutButton}
              disabled={!canRequestPayout}
              onPress={() => setConfirmOpen(true)}
            >
              {canRequestPayout
                ? `Request payout · ${formatPaise(availablePaise)}`
                : `Minimum payout ${formatPaise(minPayoutPaise)}`}
            </Button>
          )}
        </View>

        {/* Period summary */}
        <View style={styles.grid3}>
          <PeriodTile label="Today" amount={summary.todayPaise ?? 0} meta={`${summary.todayDeliveries ?? 0} jobs`} />
          <PeriodTile label="This week" amount={summary.weekPaise ?? 0} meta={`${summary.weekDeliveries ?? 0} jobs`} />
          <PeriodTile label="This month" amount={summary.monthPaise ?? 0} meta={`${summary.monthDeliveries ?? 0} jobs`} />
        </View>

        {/* Trend + breakdown */}
        <View style={styles.section}>
          <View style={styles.sectionHeader}>
            <Text style={styles.sectionTitle}>{range === "week" ? "Last 7 days" : "Last 30 days"}</Text>
            <SegmentedControl
              value={range}
              onChange={(v) => setRange(v)}
              options={[
                { value: "week", label: "7 days" },
                { value: "month", label: "30 days" },
              ]}
            />
          </View>
          <Card style={styles.card}>
            <View style={styles.trendHeader}>
              <View>
                <Text style={styles.trendLabel}>Earned in this window</Text>
                <Text style={styles.trendAmount}>{formatPaise(seriesTotal)}</Text>
              </View>
              <Text style={styles.trendDeliveries}>{series.reduce((sum: number, p: any) => sum + p.deliveries, 0)} deliveries</Text>
            </View>
            <BarChart data={series.map((p: any) => ({ label: p.label, value: p.earningsPaise }))} />
            <View style={styles.breakdown}>
              <Row label="Base fare" value={data.breakdown?.basePaise ?? 0} />
              <Row label="Distance pay" value={data.breakdown?.distancePaise ?? 0} />
              <Row label="Customer tips" value={data.breakdown?.tipPaise ?? 0} />
              <Row label="Incentives" value={data.breakdown?.incentivePaise ?? 0} />
              <View style={styles.breakdownTotal}>
                <Text style={styles.breakdownLabel}>Total</Text>
                <Text style={styles.breakdownValue}>{formatPaise(data.breakdown?.totalPaise ?? 0)}</Text>
              </View>
            </View>
            <Text style={styles.breakdownNote}>
              Breakdown covers {range === "week" ? "this week" : "this month"}. Daily incentive unlocks every 3rd completed delivery of the day.
            </Text>
          </Card>
        </View>

        {/* Payout history */}
        <View style={styles.section}>
          <SectionHeading title="Payout history" />
          {payouts.length === 0 ? (
            <Card style={[styles.card, styles.emptyCard]}>
              <View style={styles.emptyState}>
                <Text>🧾</Text>
                <Text style={styles.emptyTitle}>No payouts yet</Text>
                <Text style={styles.emptySub}>
                  Weekly settlements and any payout you request will show up here with their reference number.
                </Text>
              </View>
            </Card>
          ) : (
            <View style={styles.payoutList}>
              {payouts.map((payout: any) => (
                <View key={payout.id} style={styles.payoutItem}>
                  <View style={[styles.payoutIcon, { backgroundColor: payout.status === "paid" ? c.successSoft : c.infoSoft }]}>
                    <Text>{payout.status === "paid" ? "✅" : "⏳"}</Text>
                  </View>
                  <View style={styles.payoutBody}>
                    <Text style={styles.payoutAmount}>{formatPaise(payout.amountPaise)}</Text>
                    <Text style={styles.payoutMeta}>
                      {payout.status === "paid" ? `Settled ${formatDayTime(payout.paidAt ?? payout.createdAt)}` : `Requested ${formatDayTime(payout.createdAt)}`}
                    </Text>
                    <Text style={styles.payoutRef}>{payout.reference} · {payout.note ?? "Bank transfer"}</Text>
                  </View>
                  <StatusPill tone={payout.status === "paid" ? "success" : "info"}>
                    {payout.status === "paid" ? "Paid" : "Processing"}
                  </StatusPill>
                </View>
              ))}
            </View>
          )}
        </View>

        <Button
          variant="secondary"
          fullWidth
          style={styles.viewDeliveries}
          onPress={() => {
            // navigate to deliveries handled by App.tsx
          }}
        >
          🧾 View individual delivery earnings
        </Button>

        <ConfirmDialog
          open={confirmOpen}
          title="Request payout?"
          description={
            data
              ? `${formatPaise(availablePaise)} will be transferred to your registered bank account within 24 hours. You won't be able to request another payout until this one settles.`
              : ""
          }
          confirmLabel={payoutBusy ? "Requesting…" : "Request payout"}
          cancelLabel="Not now"
          loading={payoutBusy}
          onConfirm={() => void requestPayoutAction()}
          onCancel={() => setConfirmOpen(false)}
        />
      </ScrollView>
    </ToastProvider>
  );
}

function Row({ label, value }: { label: string; value: number }) {
  return (
    <View style={styles.breakdownRow}>
      <Text style={styles.breakdownLabel}>{label}</Text>
      <Text style={styles.breakdownValue}>{formatPaise(value)}</Text>
    </View>
  );
}

function PeriodTile({ label, amount, meta }: { label: string; amount: number; meta: string }) {
  return (
    <View style={styles.periodTile}>
      <Text style={styles.periodLabel}>{label}</Text>
      <Text style={styles.periodAmount}>{formatPaise(amount)}</Text>
      <Text style={styles.periodMeta}>{meta}</Text>
    </View>
  );
}

function EarningsSkeleton() {
  return (
    <ScrollView contentContainerStyle={styles.screen} showsVerticalScrollIndicator={false}>
      <Skeleton style={[styles.skeletonBlock, { height: 150 }]} />
      <Skeleton style={[styles.skeletonBlock, { height: 100 }]} />
      <Skeleton style={[styles.skeletonBlock, { height: 200 }]} />
      <Skeleton style={[styles.skeletonBlock, { height: 250 }]} />
    </ScrollView>
  );
}

const styles = {
  screen: { flex: 1, backgroundColor: c.canvas, paddingHorizontal: 16, paddingBottom: 20 },
  header: { marginTop: Platform.OS === "ios" ? 10 : 0, marginBottom: 16 },
  headerTitle: { fontSize: 18, fontWeight: "800", color: c.ink },
  headerSub: { fontSize: 13, color: c.inkSoft, marginTop: 2 },
  balanceCard: {
    marginBottom: 16,
    borderRadius: 24,
    padding: 16,
    backgroundColor: c.brand,
  },
  balanceRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  balanceLabel: { fontSize: 11, fontWeight: "700", color: "rgba(255,255,255,0.7)", textTransform: "uppercase", letterSpacing: 0.5 },
  balanceAmount: { fontSize: 28, fontWeight: "800", color: c.white, marginTop: 2 },
  balanceSub: { fontSize: 13, color: "rgba(255,255,255,0.85)", marginTop: 4, lineHeight: 18 },
  balanceIcon: { fontSize: 36 },
  pendingPayout: {
    marginTop: 12,
    padding: 12,
    borderRadius: 12,
    backgroundColor: "rgba(255,255,255,0.12)",
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  pendingLabel: { fontSize: 12, fontWeight: "600", color: c.white },
  pendingValue: { fontSize: 13, fontWeight: "700", color: c.brandSoft },
  payoutButton: { marginTop: 12 },
  grid3: {
    flexDirection: "row",
    gap: 8,
    marginBottom: 16,
  },
  periodTile: {
    flex: 1,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: c.lineStrong,
    backgroundColor: c.surface,
    padding: 14,
  },
  periodLabel: { fontSize: 10, fontWeight: "700", color: c.inkSoft, textTransform: "uppercase", letterSpacing: 0.5 },
  periodAmount: { fontSize: 16, fontWeight: "800", color: c.ink, marginTop: 4 },
  periodMeta: { fontSize: 12, color: c.inkMuted, marginTop: 2 },
  section: { marginBottom: 16 },
  sectionHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 10,
    paddingHorizontal: 4,
  },
  sectionTitle: { fontSize: 14, fontWeight: "700", color: c.ink },
  card: {
    marginHorizontal: 16,
    marginBottom: 12,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: c.lineStrong,
    backgroundColor: c.surface,
    overflow: "hidden",
  },
  emptyCard: { alignItems: "center", paddingVertical: 40 },
  trendHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    marginBottom: 12,
    paddingHorizontal: 16,
  },
  trendLabel: { fontSize: 11, fontWeight: "700", color: c.inkSoft, textTransform: "uppercase", letterSpacing: 0.5 },
  trendAmount: { fontSize: 18, fontWeight: "800", color: c.ink, marginTop: 2 },
  trendDeliveries: { fontSize: 12, color: c.inkMuted },
  breakdown: { paddingHorizontal: 16, marginBottom: 12 },
  breakdownRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    paddingVertical: 6,
    borderBottomWidth: 1,
    borderBottomColor: c.line,
  },
  breakdownLabel: { fontSize: 13, color: c.inkSoft },
  breakdownValue: { fontSize: 13, fontWeight: "700", color: c.ink },
  breakdownTotal: {
    flexDirection: "row",
    justifyContent: "space-between",
    paddingVertical: 8,
    borderTopWidth: 1,
    borderTopColor: c.line,
    marginTop: 8,
  },
  breakdownNote: {
    fontSize: 12,
    color: c.inkMuted,
    marginHorizontal: 16,
    marginTop: 4,
    lineHeight: 18,
  },
  emptyState: { alignItems: "center", gap: 8 },
  emptyTitle: { fontSize: 16, fontWeight: "700", color: c.ink },
  emptySub: { fontSize: 13, color: c.inkSoft, textAlign: "center", lineHeight: 20 },
  payoutList: { paddingHorizontal: 16 },
  payoutItem: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    padding: 12,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: c.lineStrong,
    backgroundColor: c.surface,
    marginBottom: 8,
  },
  payoutIcon: {
    width: 32,
    height: 32,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  payoutBody: { flex: 1, minWidth: 0 },
  payoutAmount: { fontSize: 15, fontWeight: "700", color: c.ink },
  payoutMeta: { fontSize: 12, color: c.inkSoft, marginTop: 2 },
  payoutRef: { fontSize: 11, color: c.inkMuted, marginTop: 2 },
  viewDeliveries: { marginTop: 12 },
  skeletonBlock: { backgroundColor: c.canvasDeep, borderRadius: 20, marginHorizontal: 4 },
};
