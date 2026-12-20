// @ts-nocheck
import React, { useCallback, useMemo, useState } from "react";
import { Dimensions, Linking, Platform, ScrollView, Text, TouchableOpacity, View } from "react-native";
import { apiRequest, getOrderDetail, transitionOrder, reportIssue } from "../api-adapter";
import {
  Avatar,
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  Field,
  ProgressBar,
  SectionHeading,
  Sheet,
  Skeleton,
  StatusPill,
  TextAreaField,
  ToastProvider,
  useToast,
} from "../ui-redesign";
import { c, r, t } from "../theme-redesign";
import { formatDayTime, formatKm, formatMinutes, formatPaise, formatTime } from "../lib/format-redesign";

const { width: SCREEN_WIDTH } = Dimensions.get("window");

type OrderStatus = "offered" | "accepted" | "arrived_pickup" | "picked_up" | "arrived_drop" | "delivered" | "cancelled" | "declined" | "expired";

type OrderAction = "arrive_pickup" | "pickup" | "arrive_drop" | "deliver";

type OrderDTO = {
  id: string;
  code: string;
  status: OrderStatus;
  progress: number;
  restaurant: { name: string; cuisine: string; address: string; area: string; phone: string; lat: number; lng: number; prepMinutes: number };
  customer: { name: string; phone: string; phoneMasked: string; address: string; area: string; lat: number; lng: number; notes: string | null };
  payment: { method: string; codPaise: number };
  pickupDistanceKm: number;
  deliveryDistanceKm: number;
  etaMinutes: number;
  earnings: { basePaise: number; distancePaise: number; tipPaise: number; incentivePaise: number; totalPaise: number };
  payoutStatus: string;
  offeredAt: string;
  offerExpiresAt: string;
  acceptedAt: string | null;
  arrivedPickupAt: string | null;
  pickedUpAt: string | null;
  arrivedDropAt: string | null;
  deliveredAt: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
  promisedAt: string | null;
  createdAt: string;
};

const STATUS_META: Record<OrderStatus, { tone: "brand" | "success" | "danger" | "neutral" | "warn"; label: string }> = {
  offered: { tone: "warn", label: "Awaiting acceptance" },
  accepted: { tone: "brand", label: "Heading to pickup" },
  arrived_pickup: { tone: "brand", label: "At restaurant" },
  picked_up: { tone: "brand", label: "On the way" },
  arrived_drop: { tone: "brand", label: "At customer" },
  delivered: { tone: "success", label: "Delivered" },
  cancelled: { tone: "danger", label: "Cancelled" },
  declined: { tone: "danger", label: "Declined" },
  expired: { tone: "neutral", label: "Expired" },
};

const PROGRESS_MAP: Record<OrderStatus, number> = {
  offered: 0,
  accepted: 0.1,
  arrived_pickup: 0.35,
  picked_up: 0.6,
  arrived_drop: 0.85,
  delivered: 1,
  cancelled: 0,
  declined: 0,
  expired: 0,
};

const STAGE_VIEW: Record<OrderStatus, {
  headline: string; detail: string; target: "pickup" | "drop" | null;
  primary: { action: OrderAction; label: string; busyLabel: string } | null; navigating: boolean;
}> = {
  accepted: {
    headline: "Head to the restaurant",
    detail: "Pick up the order from the restaurant.",
    target: "pickup",
    primary: { action: "arrive_pickup", label: "Arrived at restaurant", busyLabel: "Confirming…" },
    navigating: true,
  },
  arrived_pickup: {
    headline: "Collect the order",
    detail: "Confirm the order code with the kitchen before leaving.",
    target: "pickup",
    primary: { action: "pickup", label: "Confirm pickup", busyLabel: "Confirming…" },
    navigating: false,
  },
  picked_up: {
    headline: "Deliver to customer",
    detail: "Drop at the customer address.",
    target: "drop",
    primary: { action: "arrive_drop", label: "Arrived at customer", busyLabel: "Confirming…" },
    navigating: true,
  },
  arrived_drop: {
    headline: "Hand over the order",
    detail: "Complete the delivery.",
    target: "drop",
    primary: { action: "deliver", label: "Complete delivery", busyLabel: "Completing…" },
    navigating: false,
  },
  delivered: {
    headline: "Delivery completed",
    detail: "Earnings have been added to your balance.",
    target: null,
    primary: null,
    navigating: false,
  },
};

function MapPlaceholder({ rider, pickup, drop }: { rider: { lat: number; lng: number } | null; pickup: { lat: number; lng: number }; drop: { lat: number; lng: number } }) {
  return (
    <View style={styles.mapContainer}>
      <View style={styles.mapPin}>
        <Text style={styles.mapPinText}>🏍️</Text>
      </View>
      <View style={styles.mapPin}>
        <Text style={styles.mapPinText}>🏪</Text>
      </View>
      <View style={styles.mapPin}>
        <Text style={styles.mapPinText}>📍</Text>
      </View>
      <Text style={styles.mapHint}>Live map — port to expo-map-view for production</Text>
    </View>
  );
}

export default function DeliveryScreen({
  route,
  onBack,
}: {
  route: { params: { id: string } };
  onBack: () => void;
}) {
  const orderId = route.params?.id;
  const [order, setOrder] = useState<OrderDTO | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<OrderAction | null>(null);
  const [issueOpen, setIssueOpen] = useState(false);
  const [issueCategory, setIssueCategory] = useState("I can't reach the customer");
  const [issueMessage, setIssueMessage] = useState("");
  const [issueBusy, setIssueBusy] = useState<"report" | "cancel" | null>(null);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [completed, setCompleted] = useState<OrderDTO | null>(null);
  const [codCollectionOpen, setCodCollectionOpen] = useState(false);
  const [codAmountEntered, setCodAmountEntered] = useState("");
  const toast = useToast();

  const load = useCallback(async () => {
    if (!orderId) return;
    setIsLoading(true);
    try {
      const data = await getOrderDetail(orderId);
      setOrder(data ?? null);
    } catch (e: any) {
      setError(e?.message ?? "Unable to load delivery");
    } finally {
      setIsLoading(false);
    }
  }, [orderId]);

  const stage = useMemo(() => {
    if (!order) return null;
    return STAGE_VIEW[order.status] ?? STAGE_VIEW.delivered;
  }, [order]);

  const submitAction = useCallback(
    async (action: OrderAction) => {
      if (!order || busyAction) return;
      // For COD deliveries, require cash collection confirmation before completing
      if (action === "deliver" && order.payment.method === "cod") {
        setCodAmountEntered(String(order.payment.codPaise));
        setCodCollectionOpen(true);
        return;
      }
      setBusyAction(action);
      try {
        const result = await transitionOrder(order.id, action);
        setOrder(result.order ?? null);
        if (result.order?.status === "delivered") {
          setCompleted(result.order);
        }
      } catch (e: any) {
        toast({ tone: "error", title: "Couldn't update the delivery", message: e?.message ?? "Try again." });
      } finally {
        setBusyAction(null);
      }
    },
    [busyAction, order, toast],
  );

  const submitCodCollection = useCallback(async () => {
    if (!order) return;
    const amount = Number(codAmountEntered);
    if (!Number.isFinite(amount) || amount <= 0) {
      toast({ tone: "error", title: "Invalid amount", message: "Enter a valid cash amount." });
      return;
    }
    setCodCollectionOpen(false);
    setBusyAction("deliver");
    try {
      const result = await transitionOrder(order.id, "deliver", { codCollectedPaise: amount });
      setOrder(result.order ?? null);
      if (result.order?.status === "delivered") {
        setCompleted(result.order);
      }
    } catch (e: any) {
      setCodCollectionOpen(true);
      toast({ tone: "error", title: "Cash collection failed", message: e?.message ?? "Collect the exact order amount and try again." });
    } finally {
      setBusyAction(null);
    }
  }, [codAmountEntered, order]);

  const submitIssue = useCallback(
    async (cancel: boolean) => {
      if (!order || issueBusy) return;
      setIssueBusy(cancel ? "cancel" : "report");
      try {
        await reportIssue(order.id, issueCategory, issueMessage.trim() || null, cancel);
        setIssueOpen(false);
        setConfirmCancel(false);
        setIssueMessage("");
        if (cancel) {
          toast({ tone: "info", title: "Delivery cancelled", message: "Order returned to dispatch." });
        } else {
          toast({ tone: "success", title: "Support request raised" });
        }
        await load();
      } catch (e: any) {
        toast({ tone: "error", title: "Couldn't send that", message: e?.message ?? "Try again." });
      } finally {
        setIssueBusy(null);
      }
    },
    [issueBusy, issueCategory, issueMessage, order, load, toast],
  );

  const canCancel = order ? order.status === "accepted" || order.status === "arrived_pickup" : false;

  if (isLoading && !order) return <DeliverySkeleton />;
  if (error && !order) {
    return (
      <ScrollView contentContainerStyle={styles.screen}>
        <EmptyState
          icon="📦"
          title="Delivery not found"
          description={error}
          action={
            <Button variant="secondary" size="sm" onPress={onBack}>
              Back to home
            </Button>
          }
        />
      </ScrollView>
    );
  }
  if (!order) return <DeliverySkeleton />;

  const progress = PROGRESS_MAP[order.status] ?? 0;
  const statusMeta = STATUS_META[order.status];
  const navTarget = stage?.target === "drop" ? order.customer : order.restaurant;

  const openNavigation = () => {
    if (!navTarget) return;
    const url = Platform.OS === "ios"
      ? `https://maps.apple.com/?daddr=${navTarget.lat},${navTarget.lng}&q=${encodeURIComponent(navTarget.name)}`
      : `https://www.google.com/maps/dir/?api=1&destination=${navTarget.lat},${navTarget.lng}&travelmode=driving`;
    Linking.openURL(url);
  };

  return (
    <ToastProvider>
      <ScrollView
        contentContainerStyle={styles.screen}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.mapSection}>
          <MapPlaceholder
            rider={order.restaurant ? { lat: order.restaurant.lat, lng: order.restaurant.lng } : null}
            pickup={order.restaurant}
            drop={order.customer}
          />
          <View style={styles.mapHeader}>
            <StatusPill tone={statusMeta.tone} dot>{statusMeta.label}</StatusPill>
          </View>
          <View style={styles.mapControls}>
            <TouchableOpacity onPress={onBack} style={styles.controlBtn}>
              <Text>←</Text>
            </TouchableOpacity>
            <TouchableOpacity onPress={openNavigation} style={styles.controlBtn}>
              <Text>🧭</Text>
            </TouchableOpacity>
          </View>
        </View>

        <View style={styles.sheetContainer}>
          <View style={styles.sheetHandle} />
          <View style={styles.sheetHeader}>
            <Text style={styles.sheetTitle}>{stage?.headline ?? statusMeta.label}</Text>
            <Text style={styles.sheetDetail}>{stage?.detail ?? "This delivery is closed."}</Text>
            <Text style={styles.orderCode}>#{order.code}</Text>
          </View>

          <View style={styles.progressSection}>
            <Text style={styles.progressLabel}>Delivery progress</Text>
            <Text style={styles.progressPct}>{Math.round(progress * 100)}%</Text>
            <ProgressBar value={progress} />
          </View>

          <Card style={styles.card}>
            <View style={styles.cardRow}>
              <View style={styles.cardIcon}>🏪</View>
              <View style={styles.cardBody}>
                <Text style={styles.cardLabel}>Pickup</Text>
                <Text style={styles.cardValue}>{order.restaurant.name}</Text>
                <Text style={styles.cardSub}>{order.restaurant.address}, {order.restaurant.area}</Text>
                <TouchableOpacity style={styles.callRow}>
                  <Text>📞 Call restaurant</Text>
                </TouchableOpacity>
                <Text style={styles.cardMeta}>Ready in ~{order.restaurant.prepMinutes} min</Text>
              </View>
            </View>
          </Card>

          <Card style={styles.card}>
            <View style={styles.cardRow}>
              <View style={styles.cardIcon}>📍</View>
              <View style={styles.cardBody}>
                <Text style={styles.cardLabel}>Drop</Text>
                <Text style={styles.cardValue}>{order.customer.area}</Text>
                <Text style={styles.cardSub}>{order.customer.address}</Text>
                {order.customer.notes && (
                  <View style={styles.noteBox}>
                    <Text>💬 {order.customer.notes}</Text>
                  </View>
                )}
                <TouchableOpacity style={styles.callRow}>
                  <Text>📞 Call customer</Text>
                </TouchableOpacity>
                <Text style={styles.cardMeta}>{order.customer.phoneMasked}</Text>
              </View>
            </View>
          </Card>

          <View style={styles.twoCol}>
            <Card style={[styles.card, styles.smallCard]}>
              <Text style={styles.cardLabel}>Payment</Text>
              <Text style={styles.cardValue}>
                {order.payment.method === "cod" ? "Cash on delivery" : "Prepaid"}
              </Text>
              <Text style={styles.cardMeta}>
                {order.payment.method === "cod" ? `Collect ${formatPaise(order.payment.codPaise)}` : "Nothing to collect"}
              </Text>
            </Card>
            <Card style={[styles.card, styles.smallCard]}>
              <Text style={styles.cardLabel}>You earn</Text>
              <Text style={styles.cardValue}>{formatPaise(order.earnings.totalPaise)}</Text>
              <Text style={styles.cardMeta}>{formatKm(order.deliveryDistanceKm)} ride</Text>
            </Card>
          </View>

          <Card style={styles.card}>
            <View style={styles.timelineHeader}>
              <Text style={styles.timelineTitle}>Delivery progress</Text>
            </View>
            <Timeline order={order} />
          </Card>

          <View style={styles.helpRow}>
            <TouchableOpacity onPress={() => setIssueOpen(true)} style={styles.helpBtn}>
              <Text>🚩 Report an issue</Text>
            </TouchableOpacity>
          </View>

          <View style={styles.orderFooter}>
            <Text style={styles.orderFooterText}>
              Accepted {formatDayTime(order.acceptedAt)} · Offered {formatDayTime(order.offeredAt)}
            </Text>
          </View>
        </View>

        <View style={styles.actionBar}>
          {stage?.primary ? (
            <View style={styles.actionButtons}>
              {stage.navigating && navTarget && (
                <Button variant="secondary" size="lg" onPress={openNavigation} style={styles.navButton}>
                  Navigate
                </Button>
              )}
              <Button
                size="lg"
                loading={busyAction === stage.primary.action}
                disabled={busyAction !== null}
                onPress={() => void submitAction(stage.primary.action)}
                style={styles.primaryButton}
              >
                {busyAction === stage.primary.action ? stage.primary.busyLabel : stage.primary.label}
              </Button>
            </View>
          ) : (
            <Button size="lg" fullWidth onPress={onBack}>
              Back to home
            </Button>
          )}
        </View>

        <Sheet
          open={issueOpen}
          onClose={() => (issueBusy ? undefined : setIssueOpen(false))}
          title="Report an issue"
          subtitle={`Delivery #${order.code}. Tell us what's happening.`}
        >
          <View style={styles.issueCategories}>
            {[
              "I can't reach the customer",
              "Restaurant is taking too long",
              "Address or location is incorrect",
              "Vehicle problem on the way",
              "Customer refused the order",
              "Something else",
            ].map((cat) => (
              <TouchableOpacity
                key={cat}
                onPress={() => setIssueCategory(cat)}
                style={[styles.issueChip, issueCategory === cat && styles.issueChipActive]}
              >
                <Text style={[styles.issueChipText, issueCategory === cat && { color: c.brand, fontWeight: "800" }]}>
                  {cat}
                </Text>
              </TouchableOpacity>
            ))}
          </View>
          <TextAreaField
            label="Add details (optional)"
            value={issueMessage}
            onChangeText={setIssueMessage}
            rows={3}
            maxLength={500}
            placeholder="For example: gate is locked, customer isn't answering…"
          />
          <Button
            fullWidth
            loading={issueBusy === "report"}
            disabled={issueBusy !== null}
            onPress={() => void submitIssue(false)}
          >
            {issueBusy === "report" ? "Sending…" : "Submit report"}
          </Button>
          {canCancel ? (
            <Button
              variant="secondary"
              fullWidth
              onPress={() => {
                setIssueOpen(false);
                setConfirmCancel(true);
              }}
              disabled={issueBusy !== null}
            >
              Cancel this delivery
            </Button>
          ) : (
            <View style={styles.noteBox}>
              <Text>Deliveries can't be cancelled after pickup. Raise a report and rider care will help you finish it safely.</Text>
            </View>
          )}
        </Sheet>

        <ConfirmDialog
          open={confirmCancel}
          title="Cancel this delivery?"
          description="The order goes back to dispatch and you won't be paid for it."
          confirmLabel={issueBusy === "cancel" ? "Cancelling…" : "Cancel delivery"}
          cancelLabel="Keep delivery"
          tone="danger"
          loading={issueBusy === "cancel"}
          onConfirm={() => void submitIssue(true)}
          onCancel={() => setConfirmCancel(false)}
        />

        <Sheet
          open={codCollectionOpen}
          onClose={() => setCodCollectionOpen(false)}
          title="Collect cash from customer"
          subtitle={`Order #${order?.code} · Cash on delivery`}
        >
          <View style={styles.codCollectionBody}>
            <Text style={styles.codCollectionLabel}>Amount collected (₹)</Text>
            <Field
              label="Cash collected"
              value={codAmountEntered}
              onChangeText={setCodAmountEntered}
              keyboardType="numeric"
              placeholder={`0.00`}
              error={codAmountEntered && !Number.isFinite(Number(codAmountEntered)) ? "Enter a valid amount" : null}
            />
            <Text style={styles.codCollectionHint}>
              Expected: {formatPaise(order.payment.codPaise)} · Collect the exact order amount from the customer.
            </Text>
          </View>
          <View style={styles.codCollectionFooter}>
            <Button
              variant="secondary"
              fullWidth
              onPress={() => setCodCollectionOpen(false)}
              style={styles.codCollectionCancel}
            >
              Cancel
            </Button>
            <Button
              size="lg"
              fullWidth
              loading={busyAction === "deliver"}
              disabled={busyAction !== null}
              onPress={() => void submitCodCollection()}
            >
              Confirm collection
            </Button>
          </View>
        </Sheet>

        <Sheet
          open={completed !== null}
          onClose={() => {
            setCompleted(null);
            onBack();
          }}
          title="Delivery completed"
          subtitle="Nice work. The earnings are already in your balance."
        >
          {completed && (
            <>
              <View style={styles.completionHeader}>
                <Text style={styles.completionLabel}>You earned</Text>
                <Text style={styles.completionAmount}>{formatPaise(completed.earnings.totalPaise)}</Text>
                <Text style={styles.completionRoute}>{completed.restaurant.name} → {completed.customer.area}</Text>
              </View>
              <View style={styles.completionBreakdown}>
                <Row label="Base fare" value={formatPaise(completed.earnings.basePaise)} />
                <Row label="Distance pay" value={formatPaise(completed.earnings.distancePaise)} />
                {completed.earnings.tipPaise > 0 && <Row label="Customer tip" value={formatPaise(completed.earnings.tipPaise)} />}
                {completed.earnings.incentivePaise > 0 && <Row label="Daily incentive" value={formatPaise(completed.earnings.incentivePaise)} />}
              </View>
              <Button size="lg" fullWidth style={styles.completionButton} onPress={onBack}>
                Back to home
              </Button>
            </>
          )}
        </Sheet>
      </ScrollView>
    </ToastProvider>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.row}>
      <Text style={styles.rowLabel}>{label}</Text>
      <Text style={styles.rowValue}>{value}</Text>
    </View>
  );
}

function Timeline({ order }: { order: OrderDTO }) {
  const steps = [
    { key: "assigned", label: "Order assigned", at: order.acceptedAt, state: order.status !== "offered" ? "done" : "upcoming" },
    { key: "to_pickup", label: "Navigate to restaurant", at: order.acceptedAt, state: order.status === "accepted" ? "active" : order.status !== "offered" ? "done" : "upcoming" },
    { key: "at_pickup", label: "Arrived at restaurant", at: order.arrivedPickupAt, state: order.status === "arrived_pickup" ? "active" : ["picked_up","arrived_drop","delivered"].includes(order.status) ? "done" : "upcoming" },
    { key: "picked_up", label: "Order picked up", at: order.pickedUpAt, state: order.status === "picked_up" ? "active" : ["arrived_drop","delivered"].includes(order.status) ? "done" : "upcoming" },
    { key: "to_drop", label: "Navigate to customer", at: order.pickedUpAt, state: order.status === "picked_up" ? "active" : ["arrived_drop","delivered"].includes(order.status) ? "done" : "upcoming" },
    { key: "at_drop", label: "Arrived at customer", at: order.arrivedDropAt, state: order.status === "arrived_drop" ? "active" : order.status === "delivered" ? "done" : "upcoming" },
    { key: "delivered", label: "Delivery completed", at: order.deliveredAt, state: order.status === "delivered" ? "done" : "upcoming" },
  ];

  return (
    <View style={styles.timelineList}>
      {steps.map((step, i) => {
        const isLast = i === steps.length - 1;
        return (
          <View key={step.key} style={styles.timelineItem}>
            <View style={[styles.timelineConnector, { flex: 0, marginRight: 8 }]}>
              <View style={[
                styles.timelineDot,
                {
                  backgroundColor: step.state === "done" ? c.brand : step.state === "active" ? c.brand : c.line,
                  borderColor: step.state === "done" ? c.brand : c.line,
                },
              ]} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={[styles.timelineLabel, step.state === "upcoming" && { color: c.inkSoft }]}>
                {step.label}
              </Text>
              <Text style={[styles.timelineTime, step.state === "upcoming" && { color: c.inkSoft }]}>
                {step.state === "upcoming" ? "—" : formatTime(step.at)}
              </Text>
            </View>
            {!isLast && <View style={styles.timelineLine} />}
          </View>
        );
      })}
    </View>
  );
}

function DeliverySkeleton() {
  return (
    <ScrollView contentContainerStyle={styles.screen} showsVerticalScrollIndicator={false}>
      <View style={[styles.mapContainer, { height: 200 }]} />
      <Skeleton style={[styles.skeletonBlock, { height: 60, marginTop: 16 }]} />
      <Skeleton style={[styles.skeletonBlock, { height: 140, marginTop: 12 }]} />
      <Skeleton style={[styles.skeletonBlock, { height: 120, marginTop: 12 }]} />
      <Skeleton style={[styles.skeletonBlock, { height: 100, marginTop: 12 }]} />
      <Skeleton style={[styles.skeletonBlock, { height: 80, marginTop: 12 }]} />
    </ScrollView>
  );
}

const styles = {
  screen: { flex: 1, backgroundColor: c.canvas, paddingHorizontal: 16, paddingBottom: 20 },
  mapSection: { height: 200, borderRadius: 20, overflow: "hidden", marginBottom: -10 },
  mapContainer: {
    flex: 1,
    backgroundColor: c.canvasDeep,
    alignItems: "center",
    justifyContent: "center",
  },
  mapPin: {
    position: "absolute",
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: c.surface,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 2,
    borderColor: c.white,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.2,
    shadowRadius: 4,
    elevation: 4,
  },
  mapPinText: { fontSize: 16 },
  mapHint: { position: "absolute", bottom: 12, fontSize: 11, color: c.inkMuted, backgroundColor: "rgba(255,255,255,0.8)", paddingHorizontal: 8, paddingVertical: 4, borderRadius: 8 },
  mapHeader: { position: "absolute", top: 12, right: 12, zIndex: 5 },
  mapControls: { position: "absolute", bottom: 12, left: 12, flexDirection: "row", gap: 8, zIndex: 5 },
  controlBtn: { width: 40, height: 40, borderRadius: 20, backgroundColor: "rgba(255,255,255,0.9)", alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: c.lineStrong },
  sheetContainer: { marginTop: -10, borderTopLeftRadius: 24, borderTopRightRadius: 24, backgroundColor: c.surface, paddingTop: 10 },
  sheetHandle: { width: 48, height: 4, borderRadius: 2, backgroundColor: c.lineStrong, alignSelf: "center", marginBottom: 12 },
  sheetHeader: { paddingHorizontal: 16, marginBottom: 16 },
  sheetTitle: { fontSize: 18, fontWeight: "800", color: c.ink },
  sheetDetail: { fontSize: 14, color: c.inkSoft, marginTop: 4, lineHeight: 20 },
  orderCode: { fontSize: 13, fontWeight: "700", color: c.inkMuted, marginTop: 8 },
  progressSection: { paddingHorizontal: 16, marginBottom: 16 },
  progressLabel: { fontSize: 12, fontWeight: "600", color: c.inkSoft },
  progressPct: { fontSize: 14, fontWeight: "800", color: c.brand, marginTop: 4 },
  card: {
    marginHorizontal: 16,
    marginBottom: 12,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: c.lineStrong,
    backgroundColor: c.surface,
    overflow: "hidden",
  },
  smallCard: { flex: 1, marginRight: 8 },
  cardRow: { flexDirection: "row", alignItems: "center", gap: 10, padding: 14 },
  cardIcon: { fontSize: 24 },
  cardBody: { flex: 1, minWidth: 0 },
  cardLabel: { fontSize: 11, fontWeight: "700", color: c.inkSoft, textTransform: "uppercase", letterSpacing: 0.5 },
  cardValue: { fontSize: 15, fontWeight: "700", color: c.ink, marginTop: 2 },
  cardSub: { fontSize: 13, color: c.inkSoft, marginTop: 2, lineHeight: 18 },
  cardMeta: { fontSize: 12, color: c.inkMuted, marginTop: 6 },
  callRow: { marginTop: 8, paddingVertical: 6, borderTopWidth: 1, borderColor: c.line },
  noteBox: { marginTop: 8, padding: 10, borderRadius: 10, backgroundColor: c.warnSoft },
  twoCol: { flexDirection: "row", gap: 8, marginHorizontal: 16, marginBottom: 12 },
  timelineHeader: { paddingHorizontal: 16, marginBottom: 12 },
  timelineTitle: { fontSize: 14, fontWeight: "700", color: c.ink },
  timelineList: { paddingHorizontal: 16 },
  timelineItem: { flexDirection: "row", alignItems: "flex-start", marginBottom: 14 },
  timelineConnector: { alignItems: "center" },
  timelineDot: { width: 10, height: 10, borderRadius: 5, borderWidth: 2 },
  timelineLine: { width: 2, backgroundColor: c.line, marginLeft: 4, flex: 1 },
  timelineLabel: { fontSize: 14, fontWeight: "600", color: c.ink, marginLeft: 8 },
  timelineTime: { fontSize: 11, color: c.inkMuted, marginLeft: 8, marginTop: 2 },
  helpRow: { marginHorizontal: 16, marginBottom: 12, flexDirection: "row", gap: 8 },
  helpBtn: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingVertical: 10,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: c.lineStrong,
    backgroundColor: c.surface,
  },
  orderFooter: { marginHorizontal: 16, marginTop: 8, marginBottom: 12 },
  orderFooterText: { fontSize: 12, color: c.inkMuted },
  actionBar: {
    position: "absolute",
    bottom: 0,
    left: 0,
    right: 0,
    padding: 16,
    paddingBottom: Math.max(12, Platform.OS === "ios" ? 34 : 0),
    backgroundColor: "rgba(255,255,255,0.95)",
    borderTopWidth: 1,
    borderTopColor: c.lineStrong,
  },
  actionButtons: { flexDirection: "row", gap: 8 },
  navButton: { flex: 1 },
  primaryButton: { flex: 1.5 },
  issueCategories: { marginHorizontal: 16, marginBottom: 12, flexDirection: "row", flexWrap: "wrap", gap: 8 },
  issueChip: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: c.lineStrong,
    backgroundColor: c.surface,
  },
  issueChipActive: { borderColor: c.brand, backgroundColor: c.brandTint },
  issueChipText: { fontSize: 13, color: c.ink },
  completionHeader: { alignItems: "center", paddingHorizontal: 16, marginBottom: 16 },
  completionLabel: { fontSize: 11, fontWeight: "700", color: c.brand, textTransform: "uppercase", letterSpacing: 0.5 },
  completionAmount: { fontSize: 30, fontWeight: "800", color: c.brand, marginTop: 4 },
  completionRoute: { fontSize: 13, color: c.inkSoft, marginTop: 4 },
  completionBreakdown: { marginHorizontal: 16, marginBottom: 16 },
  completionButton: { marginTop: 16 },
  row: { flexDirection: "row", justifyContent: "space-between", paddingVertical: 6, borderBottomWidth: 1, borderBottomColor: c.line },
  rowLabel: { fontSize: 13, color: c.inkSoft },
  rowValue: { fontSize: 13, fontWeight: "700", color: c.ink },
  codCollectionBody: { paddingHorizontal: 16, marginBottom: 16 },
  codCollectionLabel: { fontSize: 11, fontWeight: "700", color: c.inkSoft, textTransform: "uppercase", letterSpacing: 0.5, marginBottom: 8 },
  codCollectionHint: { fontSize: 12, color: c.inkMuted, marginTop: 8, lineHeight: 18 },
  codCollectionFooter: { paddingHorizontal: 16, gap: 8, marginBottom: 16 },
  codCollectionCancel: {},
  skeletonBlock: { backgroundColor: c.canvasDeep, borderRadius: 20, marginHorizontal: 4 },
};

