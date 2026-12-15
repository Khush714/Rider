"use client";
/* eslint-disable @typescript-eslint/no-explicit-any */
import { use, useEffect, useState } from "react";
import dynamic from "next/dynamic";
import { Badge, Icon, Logo, Spinner } from "@/components/ui";

const MapView = dynamic(() => import("@/components/MapView"), { ssr: false, loading: () => <div className="h-[300px] animate-pulse rounded-2xl bg-line" /> });

const STEPS = [
  ["FINDING_RIDER", "Finding a rider"], ["RIDER_ASSIGNED", "Rider assigned"], ["RIDER_AT_RESTAURANT", "At restaurant"], ["PICKED_UP", "Picked up"], ["ON_THE_WAY", "On the way"], ["DELIVERED", "Delivered"],
];
const ORDER: Record<string, number> = { AWAITING_RESTAURANT_REQUEST: 0, FINDING_RIDER: 0, RIDER_ASSIGNED: 1, RIDER_ARRIVING_AT_RESTAURANT: 1, RIDER_AT_RESTAURANT: 2, PICKED_UP: 3, ON_THE_WAY: 4, DELIVERED: 5 };

export default function Track({ params }: { params: Promise<{ token: string }> }) {
  const { token } = use(params);
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let stop = false;
    const load = async () => {
      try { const r = await fetch(`/api/tracking/${token}`, { cache: "no-store" }); const j = await r.json(); if (!r.ok) throw new Error(j?.error?.message ?? "Not found"); if (!stop) { setD(j.data); setErr(null); } }
      catch (e) { if (!stop) setErr((e as Error).message); }
    };
    void load();
    const t = setInterval(() => document.visibilityState === "visible" && void load(), 10000);
    return () => { stop = true; clearInterval(t); };
  }, [token]);

  if (err && !d) return <div className="grid min-h-dvh place-items-center px-6 text-center"><div><Icon name="alert" size={36} className="mx-auto text-ink-3" /><div className="mt-3 text-xl font-bold">Tracking unavailable</div><p className="mt-1 text-ink-3">{err}</p></div></div>;
  if (!d) return <div className="grid min-h-dvh place-items-center"><Spinner size={28} /></div>;
  const idx = ORDER[d.customerStatus] ?? 0;
  const terminal = ["DELIVERY_CANCELLED", "DELIVERY_FAILED"].includes(d.customerStatus);
  const markers: any[] = [
    ...(d.restaurant ? [{ id: "r", lat: d.restaurant.lat, lng: d.restaurant.lng, kind: "restaurant", label: d.restaurant.name }] : []),
    ...(d.drop ? [{ id: "d", lat: d.drop.lat, lng: d.drop.lng, kind: "customer", label: "Your location" }] : []),
    ...(d.riderLocation ? [{
      id: "me",
      lat: d.riderLocation.lat,
      lng: d.riderLocation.lng,
      kind: "rider",
      label: d.rider?.firstName,
      heading: d.riderLocation.heading,
      accuracyM: d.riderLocation.accuracyM,
    }] : []),
  ];
  return (
    <div className="mx-auto min-h-dvh max-w-md px-5 pb-10 pt-6">
      <Logo />
      <div className="mt-6 rounded-3xl bg-ink p-6 text-white">
        <div className="text-sm text-white/60">{d.restaurantName} · {d.orderRef}</div>
        <div className="mt-1 text-3xl font-extrabold tracking-tight">{terminal ? (d.customerStatus === "DELIVERY_CANCELLED" ? "Delivery cancelled" : "Delivery unsuccessful") : STEPS[Math.min(idx, 5)][1]}</div>
        {d.eta && !terminal && idx < 5 && (
          <div className="mt-3 flex items-baseline gap-2">
            <span className="num text-5xl font-extrabold">
              {d.eta.minutesMin != null && d.eta.minutesMax != null && d.eta.minutesMin !== d.eta.minutesMax
                ? `${d.eta.minutesMin}–${d.eta.minutesMax}`
                : d.eta.minutes}
            </span>
            <span className="text-white/70">min · {d.eta.basis === "live_route" ? "live route" : "estimated"}</span>
          </div>
        )}
        {idx === 5 && <div className="mt-2 text-white/70">Enjoy your meal 🎉</div>}
      </div>
      {!terminal && <div className="card mt-4 p-5">{STEPS.map(([k, l], i) => <div key={k} className="flex items-center gap-3 py-2"><div className={`grid h-6 w-6 place-items-center rounded-full text-[11px] font-bold ${i < idx ? "bg-go text-white" : i === idx ? "bg-ink text-white" : "bg-line text-ink-3"}`}>{i < idx ? <Icon name="check" size={13} stroke={3} /> : i + 1}</div><span className={i <= idx ? "font-semibold" : "text-ink-3"}>{l}</span></div>)}</div>}
      {d.rider && !terminal && <div className="card mt-4 flex items-center gap-4 p-4"><div className="grid h-12 w-12 place-items-center rounded-2xl bg-brand-50 text-xl font-extrabold text-brand-600">{d.rider.firstName[0]}</div><div className="flex-1"><div className="font-bold">{d.rider.firstName} is your delivery partner</div><div className="text-sm text-ink-3">{d.rider.vehicleType?.replace(/_/g, " ").toLowerCase()}{d.rider.vehicleLast4 ? ` · •• ${d.rider.vehicleLast4}` : ""}</div></div></div>}
      {!terminal && idx < 5 && (d.riderLocation ? <div className="mt-4"><MapView markers={markers} height={300} /><p className="mt-2 text-center text-[12px] text-ink-3">Updated {d.riderLocation.ageSec}s ago</p></div> : d.trackingMessage ? <div className="mt-4 flex items-center gap-2 rounded-2xl bg-warn-50 p-4 text-sm font-medium text-warn"><Icon name="gps" size={18} />{d.trackingMessage}</div> : null)}
      {d.cancelledReason && <div className="mt-4"><Badge tone="bad">{d.cancelledReason}</Badge></div>}
      <p className="mt-8 text-center text-[12px] text-ink-3">Your delivery code is shown in the Savour app. Never share it before your order arrives.</p>
    </div>
  );
}
