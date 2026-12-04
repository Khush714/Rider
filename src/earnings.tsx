import React, { useEffect, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { api, CashReconciliation, EarningEntry, Earnings, Incentive, rupees } from "./api";
import { Banner, Btn, Card, Stat, s } from "./ui";
import { c, t } from "./theme";

type Tab = "history" | "incentives" | "cash";

export function EarningsScreen({ onBack }: { onBack: () => void }) {
  const [tab, setTab] = useState<Tab>("history");
  const [summary, setSummary] = useState<Earnings | null>(null);
  const [entries, setEntries] = useState<EarningEntry[]>([]);
  const [incentives, setIncentives] = useState<Incentive[]>([]);
  const [cash, setCash] = useState<CashReconciliation[]>([]);
  const [openId, setOpenId] = useState<string | null>(null);
  const [err, setErr] = useState("");

  useEffect(() => {
    let alive = true;
    void Promise.allSettled([
      api<Earnings>("/rider/earnings/summary"),
      api<EarningEntry[]>("/rider/earnings/history"),
      api<Incentive[]>("/rider/incentives"),
      api<CashReconciliation[]>("/rider/cash-reconciliation"),
    ]).then(([s1, s2, s3, s4]) => {
      if (!alive) return;
      if (s1.status === "fulfilled") setSummary(s1.value);
      if (s2.status === "fulfilled") setEntries(Array.isArray(s2.value) ? s2.value : []);
      if (s3.status === "fulfilled") setIncentives(Array.isArray(s3.value) ? s3.value : []);
      if (s4.status === "fulfilled") setCash(Array.isArray(s4.value) ? s4.value : []);
      if ([s1, s2, s3, s4].some((r) => r.status === "rejected")) {
        setErr("Some earnings data could not be loaded. Check your connection and backend.");
      }
    });
    return () => { alive = false; };
  }, []);

  const tabBtn = (key: Tab, label: string) => {
    const selected = tab === key;
    return (
      <Pressable
        key={key}
        accessibilityRole="button"
        onPress={() => setTab(key)}
        style={{
          minHeight: 44, justifyContent: "center", paddingHorizontal: 14, borderRadius: 999,
          borderWidth: 1.5, borderColor: selected ? c.chili : c.line,
          backgroundColor: selected ? c.chili : c.card,
        }}
      >
        <Text style={{ color: selected ? "#fff" : c.ink, fontWeight: "700" }}>{label}</Text>
      </Pressable>
    );
  };

  return (
    <ScrollView contentContainerStyle={[s.screen, { flexGrow: 1 }]}>
      <Text style={t.h1}>Earnings</Text>
      {!!err && <Banner tone="warn" text={err} />}

      <Card>
        <View style={{ flexDirection: "row", gap: 12 }}><Stat label="Today" value={summary ? rupees(summary.todayPaise) : "—"} /><Stat label="Deliveries" value={summary ? String(summary.deliveriesToday) : "—"} /></View>
        <View style={{ flexDirection: "row", gap: 12 }}><Stat label="This week" value={summary ? rupees(summary.weekPaise) : "—"} /><Stat label="Payable" value={summary ? rupees(summary.payablePaise) : "—"} /></View>
        <Text style={t.sub}>Pending: {summary ? rupees(summary.pendingPaise) : "—"}</Text>
      </Card>

      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {tabBtn("history", "History")}
        {tabBtn("incentives", "Incentives")}
        {tabBtn("cash", "Cash")}
      </View>

      {tab === "history" && (
        <Card>
          <Text style={t.h2}>Delivery history</Text>
          {entries.length === 0 ? <Text style={t.sub}>No deliveries yet.</Text> : entries.map((e) => {
            const open = openId === e.id;
            return (
              <Pressable key={e.id} onPress={() => setOpenId(open ? null : e.id)} style={{ paddingVertical: 10, borderBottomWidth: 1, borderColor: c.line, gap: 4 }}>
                <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
                  <Text style={t.body}>{e.orderCode}</Text>
                  <Text style={[t.body, { fontWeight: "700" }]}>{rupees(e.totalPaise)}</Text>
                </View>
                <Text style={t.sub}>{new Date(e.createdAt).toLocaleString()} · {e.status.toLowerCase()}</Text>
                {open && (
                  <View style={{ gap: 2, marginTop: 4 }}>
                    <Text style={t.sub}>Distance: {e.distanceKm.toFixed(1)} km · Time: {e.minutes} min</Text>
                    <Text style={t.sub}>Fee: {rupees(e.feePaise)}</Text>
                    <Text style={t.sub}>Incentive: {rupees(e.incentivePaise)}</Text>
                    <Text style={t.sub}>Tip: {rupees(e.tipPaise)}</Text>
                    <Text style={t.sub}>Deduction: -{rupees(e.deductionPaise)}</Text>
                  </View>
                )}
              </Pressable>
            );
          })}
        </Card>
      )}

      {tab === "incentives" && (
        <Card>
          <Text style={t.h2}>Incentives</Text>
          {incentives.length === 0 ? <Text style={t.sub}>No active incentives.</Text> : incentives.map((i) => {
            const pct = i.target > 0 ? Math.min(100, Math.round((i.progress / i.target) * 100)) : 0;
            return (
              <View key={i.id} style={{ gap: 6, paddingVertical: 8, borderBottomWidth: 1, borderColor: c.line }}>
                <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
                  <Text style={t.body}>{i.title}</Text>
                  <Text style={{ color: c.go, fontWeight: "700" }}>{rupees(i.bonusPaise)}</Text>
                </View>
                <Text style={t.sub}>{i.description}</Text>
                <View style={{ height: 8, backgroundColor: c.line, borderRadius: 999 }}>
                  <View style={{ width: `${pct}%`, height: 8, backgroundColor: c.go, borderRadius: 999 }} />
                </View>
                <Text style={t.sub}>{i.progress}/{i.target} · {pct}%{i.expiresAt ? ` · expires ${new Date(i.expiresAt).toLocaleDateString()}` : ""}</Text>
              </View>
            );
          })}
        </Card>
      )}

      {tab === "cash" && (
        <Card>
          <Text style={t.h2}>Cash reconciliation</Text>
          {cash.length === 0 ? <Text style={t.sub}>No cash deliveries yet.</Text> : cash.map((r) => (
            <View key={r.id} style={{ gap: 2, paddingVertical: 8, borderBottomWidth: 1, borderColor: c.line }}>
              <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
                <Text style={t.body}>{r.orderCode}</Text>
                <Text style={{ fontWeight: "700", color: r.status === "BALANCED" || r.status === "DEPOSITED" ? c.go : c.warn }}>{r.status.toLowerCase()}</Text>
              </View>
              <Text style={t.sub}>Due {rupees(r.duePaise)} · Collected {rupees(r.collectedPaise)}</Text>
              <Text style={t.sub}>{new Date(r.createdAt).toLocaleString()}{r.reference ? ` · ${r.reference}` : ""}</Text>
            </View>
          ))}
        </Card>
      )}

      <Btn kind="ghost" label="Back" onPress={onBack} />
    </ScrollView>
  );
}
