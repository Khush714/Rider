import React, { useEffect, useRef, useState } from "react";
import { Platform, Pressable, ScrollView, Text, View } from "react-native";
import * as Location from "expo-location";
import { api, ApiError, SosEvent, SupportTicket } from "./api";
import { sendAction, QueuedError } from "./actionQueue";
import { Banner, Btn, Card, Field, s } from "./ui";
import { c, t } from "./theme";

type Tab = "help" | "tickets" | "new" | "sos";

const msg = (e: unknown) =>
  e instanceof ApiError || e instanceof QueuedError ? e.message : "Something went wrong.";

const FAQS = [
  { q: "I cannot go online", a: "Grant foreground and background location, then disable battery optimisation for Savour Rider. Reopen the app and try again." },
  { q: "The customer code does not work", a: "Ask the customer to check the SMS, then use Resend customer OTP. After repeated failures, mark them unavailable and contact support." },
  { q: "The restaurant is not ready", a: "Use Order not ready. A wait timer starts and pickup is not confirmed until you explicitly confirm it." },
  { q: "How is payout calculated?", a: "Trip distance, time, incentives and tips appear in Earnings history. COD orders must be counted before completion." },
  { q: "My documents were rejected", a: "Open Profile → View registration, check the rejection reason and request a fresh upload link for that document." },
];

const CATEGORIES = ["Delivery", "Payment", "Safety", "App issue", "Account", "Other"];

async function currentCoords(): Promise<{ lat?: number; lng?: number }> {
  if (Platform.OS === "web") return {};
  try {
    const perm = await Location.requestForegroundPermissionsAsync();
    if (perm.status !== "granted") return {};
    const pos = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
    return { lat: pos.coords.latitude, lng: pos.coords.longitude };
  } catch {
    return {};
  }
}

export function SupportScreen({ onBack, deliveryId }: { onBack: () => void; deliveryId?: string }) {
  const [tab, setTab] = useState<Tab>(deliveryId ? "new" : "help");
  const [tickets, setTickets] = useState<SupportTicket[]>([]);
  const [ticketErr, setTicketErr] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);
  const [thread, setThread] = useState<SupportTicket | null>(null);
  const [reply, setReply] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [form, setForm] = useState({ subject: "", category: "Delivery", body: "" });
  const [sos, setSos] = useState<SosEvent | null>(null);
  const ticketSeq = useRef(0);
  const replySeq = useRef(0);
  const sosSeq = useRef(0);

  const loadTickets = async () => {
    try {
      const rows = await api<SupportTicket[]>("/rider/support/tickets");
      setTickets(Array.isArray(rows) ? rows : []);
      setTicketErr("");
    } catch (e) {
      setTicketErr(msg(e));
    }
  };

  useEffect(() => { void loadTickets(); }, []);

  useEffect(() => {
    if (!openId) { setThread(null); return; }
    let alive = true;
    void api<SupportTicket>(`/rider/support/tickets/${openId}`)
      .then((row) => { if (alive) setThread(row); })
      .catch((e) => { if (alive) setErr(msg(e)); });
    return () => { alive = false; };
  }, [openId]);

  const createTicket = async () => {
    setBusy(true); setErr("");
    try {
      ticketSeq.current += 1;
      const created = await sendAction<SupportTicket>("/rider/support/tickets", {
        method: "POST",
        body: {
          subject: form.subject || "Delivery support",
          category: form.category,
          body: form.body,
          ...(deliveryId ? { linkedDeliveryId: deliveryId } : {}),
        },
        idem: `ticket:${ticketSeq.current}`,
      });
      setForm({ subject: "", category: "Delivery", body: "" });
      await loadTickets();
      setOpenId(created.id);
      setTab("tickets");
    } catch (e) { setErr(msg(e)); }
    finally { setBusy(false); }
  };

  const sendReply = async () => {
    if (!openId || !reply.trim()) return;
    setBusy(true); setErr("");
    try {
      replySeq.current += 1;
      await sendAction(`/rider/support/tickets/${openId}/messages`, {
        method: "POST",
        body: { body: reply.trim() },
        idem: `${openId}:REPLY:${replySeq.current}`,
      });
      setReply("");
      const updated = await api<SupportTicket>(`/rider/support/tickets/${openId}`);
      setThread(updated);
    } catch (e) { setErr(msg(e)); }
    finally { setBusy(false); }
  };

  const triggerSos = async () => {
    setBusy(true); setErr("");
    try {
      sosSeq.current += 1;
      const coords = await currentCoords();
      const result = await sendAction<SosEvent>("/rider/sos", {
        method: "POST",
        body: { at: new Date().toISOString(), ...coords },
        idem: `sos:${sosSeq.current}`,
      });
      setSos(result);
    } catch (e) { setErr(msg(e)); }
    finally { setBusy(false); }
  };

  return (
    <ScrollView contentContainerStyle={[s.screen, { flexGrow: 1 }]}>
      <Text style={t.h1}>Help & support</Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {([["help", "FAQs"], ["tickets", "Tickets"], ["new", "New ticket"], ["sos", "SOS"]] as const).map(([key, label]) => {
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
        })}
      </View>
      {!!err && <Banner tone="bad" text={err} />}

      {tab === "help" && (
        <Card>
          <Text style={t.h2}>Common questions</Text>
          {FAQS.map((f) => (
            <View key={f.q} style={{ gap: 4 }}>
              <Text style={t.body}>{f.q}</Text>
              <Text style={t.sub}>{f.a}</Text>
            </View>
          ))}
        </Card>
      )}

      {tab === "tickets" && (
        <Card>
          <Text style={t.h2}>Your tickets</Text>
          {!!ticketErr && <Banner tone="warn" text={ticketErr} />}
          {tickets.length === 0 ? <Text style={t.sub}>No tickets yet.</Text> : tickets.map((ticket) => (
            <Pressable
              key={ticket.id}
              accessibilityRole="button"
              onPress={() => setOpenId(ticket.id)}
              style={{ paddingVertical: 12, borderBottomWidth: 1, borderColor: c.line }}
            >
              <Text style={t.body}>{ticket.subject}</Text>
              <Text style={t.sub}>{ticket.category} · {ticket.status.toLowerCase()} · {new Date(ticket.createdAt).toLocaleString()}</Text>
            </Pressable>
          ))}
        </Card>
      )}

      {!!openId && tab === "tickets" && (
        <Card>
          <Text style={t.h2}>{thread?.subject ?? "Ticket"}</Text>
          <Text style={t.sub}>{thread?.status?.toLowerCase() ?? "Loading…"}</Text>
          {!!thread?.body && <Text style={t.body}>{thread.body}</Text>}
          {(thread?.messages ?? []).map((m) => (
            <View key={m.id} style={{ gap: 2 }}>
              <Text style={{ fontWeight: "700", color: m.from === "RIDER" ? c.chili : c.sub }}>{m.from}</Text>
              <Text style={t.body}>{m.body}</Text>
            </View>
          ))}
          <Field placeholder="Write a reply" value={reply} onChangeText={setReply} multiline />
          <Btn busy={busy} disabled={!reply.trim()} label="Send reply" onPress={sendReply} />
          <Btn kind="ghost" label="Close thread" onPress={() => setOpenId(null)} />
        </Card>
      )}

      {tab === "new" && (
        <Card>
          <Text style={t.h2}>New ticket</Text>
          {!!deliveryId && <Text style={t.sub}>Linked to delivery {deliveryId}</Text>}
          <Field placeholder="Subject" value={form.subject} onChangeText={(v) => setForm((f) => ({ ...f, subject: v }))} />
          <Text style={t.body}>Category</Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            {CATEGORIES.map((category) => {
              const selected = form.category === category;
              return (
                <Pressable
                  key={category}
                  accessibilityRole="button"
                  onPress={() => setForm((f) => ({ ...f, category }))}
                  style={{
                    minHeight: 44, justifyContent: "center", paddingHorizontal: 14, borderRadius: 999,
                    borderWidth: 1.5, borderColor: selected ? c.chili : c.line,
                    backgroundColor: selected ? c.chili : c.card,
                  }}
                >
                  <Text style={{ color: selected ? "#fff" : c.ink, fontWeight: "700" }}>{category}</Text>
                </Pressable>
              );
            })}
          </View>
          <Field placeholder="What happened?" value={form.body} onChangeText={(v) => setForm((f) => ({ ...f, body: v }))} multiline />
          <Btn busy={busy} label="Submit ticket" onPress={createTicket} />
        </Card>
      )}

      {tab === "sos" && (
        <Card tone="bad">
          <Text style={t.h2}>Emergency SOS</Text>
          <Text style={t.sub}>Sends your live location to Savour support and requests a callback.</Text>
          <Btn kind="danger" busy={busy} label="Send SOS now" onPress={triggerSos} />
          {!!sos && (
            <View style={{ gap: 4 }}>
              <Text style={t.body}>Acknowledged · {sos.status.toLowerCase()}</Text>
              <Text style={t.sub}>Reference {sos.id}</Text>
              <Text style={t.sub}>Callback in about {sos.callbackEtaMinutes ?? 5} minutes</Text>
              {!!sos.lat && <Text style={t.sub}>Location captured</Text>}
            </View>
          )}
        </Card>
      )}

      <Btn kind="ghost" label="Back" onPress={onBack} />
    </ScrollView>
  );
}
