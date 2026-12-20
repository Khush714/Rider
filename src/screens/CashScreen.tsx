// @ts-nocheck
import React, { useCallback, useState } from "react";
import { Dimensions, Platform, ScrollView, Text, View } from "react-native";
import { getCash } from "../api-adapter";
import {
  Button,
  Card,
  EmptyState,
  SectionHeading,
  Skeleton,
  StatusPill,
  ToastProvider,
  useToast,
} from "../ui-redesign";
import { c, r, t } from "../theme-redesign";
import { formatPaise } from "../lib/format-redesign";

const { width: SCREEN_WIDTH } = Dimensions.get("window");

type CashDTO = {
  collectedPaise: number;
  handedOverPaise: number;
  duePaise: number;
  codDeliveries: number;
};

type CodDelivery = {
  id: string;
  orderCode: string;
  codAmountPaise: number;
  codCollectedPaise: number;
  status: "BALANCED" | "SHORT" | "EXCESS";
  createdAt: string;
};

export default function CashScreen() {
  const [data, setData] = useState<CashDTO | null>(null);
  const [codDeliveries, setCodDeliveries] = useState<CodDelivery[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const toast = useToast();

  const load = useCallback(async () => {
    setIsLoading(true);
    try {
      const cash = await getCash();
      setData(cash);
    } catch (e: any) {
      setError(e?.message ?? "Unable to load cash collections");
    } finally {
      setIsLoading(false);
    }
  }, []);

  // COD delivery list is derived from the cash data in the backend;
  // the rider cash endpoint returns aggregated totals. Individual COD
  // delivery detail can be added when the backend exposes a per-order
  // cash entries endpoint. For now we show the summary cards.
  // TODO: Replace with real per-order COD entries from /rider/cash/entries

  if (isLoading && !data) return <CashSkeleton />;
  if (error && !data) {
    return (
      <ScrollView contentContainerStyle={styles.screen}>
        <EmptyState
          icon="⚠️"
          title="Couldn't load cash"
          description={error}
          action={
            <Button variant="secondary" size="sm" onPress={load}>
              Try again
            </Button>
          }
        />
      </ScrollView>
    );
  }
  if (!data) return <CashSkeleton />;

  return (
    <ToastProvider>
      <ScrollView
        contentContainerStyle={styles.screen}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.header}>
          <Text style={styles.headerTitle}>Cash Collections</Text>
          <Text style={styles.headerSub}>
            Cash collected from COD orders. This is separate from your delivery earnings.
          </Text>
        </View>

        {/* Summary cards */}
        <View style={styles.grid3}>
          <StatCard
            label="Collected"
            value={formatPaise(data.collectedPaise)}
            sub={`${data.codDeliveries} COD order${data.codDeliveries !== 1 ? "s" : ""}`}
            tone="brand"
            icon="💵"
          />
          <StatCard
            label="Handed over to ops"
            value={formatPaise(data.handedOverPaise)}
            sub="Cash you've deposited with Savour"
            tone="success"
            icon="🏦"
          />
          <StatCard
            label="Still due (unreconciled)"
            value={formatPaise(data.duePaise)}
            sub={data.duePaise > 0 ? "Hand this cash to ops at your next drop-off" : "All clear — nothing owed"}
            tone={data.duePaise > 0 ? "warn" : "success"}
            icon={data.duePaise > 0 ? "⚠️" : "✅"}
          />
        </View>

        {/* Info card */}
        <Card style={styles.infoCard}>
          <View style={styles.infoBody}>
            <Text style={styles.infoTitle}>How cash works</Text>
            <Text style={styles.infoText}>
              For cash-on-delivery orders, you collect the order amount from the
              customer at the doorstep. This cash is <b>not</b> your earnings — it
              belongs to Savour and must be handed over to operations. Your delivery
              earnings (fee + distance + tips) are paid out separately to your bank.
            </Text>
            <View style={styles.infoRule} />
            <Text style={styles.infoSmall}>
              Hand over cash to any Savour ops executive with a receipt reference.
              Your "due" balance reduces once the handover is recorded.
            </Text>
          </View>
        </Card>

        {/* COD deliveries list placeholder */}
        <View style={styles.section}>
          <SectionHeading title="Recent COD collections" />
          <EmptyState
            icon="📦"
            title="No COD deliveries yet"
            description="Completed cash-on-delivery orders will appear here with the amount you collected and whether it matches the order total."
          />
        </View>
      </ScrollView>
    </ToastProvider>
  );
}

function StatCard({ label, value, sub, tone, icon }: { label: string; value: string; sub: string; tone: "brand" | "success" | "warn"; icon: string }) {
  const toneColors: Record<string, { bg: string; text: string }> = {
    brand: { bg: c.brand, text: c.white },
    success: { bg: c.successSoft ?? c.brand, text: c.ink },
    warn: { bg: c.warnSoft ?? "#FEF3C7", text: c.ink },
  };
  const tc = toneColors[tone];
  return (
    <Card style={[styles.statCard, { backgroundColor: tc.bg }]}>
      <View style={styles.statTop}>
        <View style={styles.statIcon}>{icon}</View>
        <Text style={styles.statLabel}>{label}</Text>
      </View>
      <Text style={styles.statValue}>{value}</Text>
      <Text style={styles.statSub}>{sub}</Text>
    </Card>
  );
}

function CashSkeleton() {
  return (
    <ScrollView contentContainerStyle={styles.screen} showsVerticalScrollIndicator={false}>
      <Skeleton style={[styles.skeletonBlock, { height: 60 }]} />
      <Skeleton style={[styles.skeletonBlock, { height: 100 }]} />
      <Skeleton style={[styles.skeletonBlock, { height: 100 }]} />
      <Skeleton style={[styles.skeletonBlock, { height: 100 }]} />
      <Skeleton style={[styles.skeletonBlock, { height: 200 }]} />
    </ScrollView>
  );
}

const styles = {
  screen: { flex: 1, backgroundColor: c.canvas, paddingHorizontal: 16, paddingBottom: 20 },
  header: { marginTop: Platform.OS === "ios" ? 10 : 0, marginBottom: 20 },
  headerTitle: { fontSize: 18, fontWeight: "800", color: c.ink },
  headerSub: { fontSize: 13, color: c.inkSoft, marginTop: 2 },
  grid3: {
    flexDirection: "row",
    gap: 8,
    marginBottom: 16,
  },
  statCard: {
    flex: 1,
    borderRadius: 16,
    padding: 14,
    overflow: "hidden",
  },
  statTop: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
    marginBottom: 8,
  },
  statIcon: { fontSize: 20 },
  statLabel: { fontSize: 10, fontWeight: "700", color: "rgba(255,255,255,0.8)", textTransform: "uppercase", letterSpacing: 0.5, marginBottom: 4 },
  statValue: { fontSize: 20, fontWeight: "800", color: c.white },
  statSub: { fontSize: 11, color: "rgba(255,255,255,0.85)", marginTop: 2 },
  infoCard: {
    marginBottom: 16,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: c.lineStrong,
    backgroundColor: c.surface,
    overflow: "hidden",
  },
  infoBody: { padding: 16 },
  infoTitle: { fontSize: 14, fontWeight: "800", color: c.ink, marginBottom: 8 },
  infoText: { fontSize: 13, color: c.inkSoft, lineHeight: 20, marginBottom: 12 },
  infoRule: { height: 1, backgroundColor: c.line, marginVertical: 10 },
  infoSmall: { fontSize: 12, color: c.inkMuted, lineHeight: 18 },
  section: { marginBottom: 16 },
  skeletonBlock: { backgroundColor: c.canvasDeep, borderRadius: 20, marginHorizontal: 4 },
};