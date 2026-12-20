"use client";

import "leaflet/dist/leaflet.css";
import L from "leaflet";
import { useEffect, useRef, useState } from "react";
import { Icon } from "@/components/rider-v2/icons";

export type MapPoint = { lat: number; lng: number };

type Props = {
  rider: MapPoint | null;
  pickup: MapPoint | null;
  drop: MapPoint | null;
  route: [number, number][] | null;
  focus: "pickup" | "drop" | null;
  recenterSignal: number;
};

const STORE_GLYPH =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4.2 9.6 5.7 4.2h12.6l1.5 5.4M4.2 9.6h15.6M4.2 9.6V20h15.6V9.6M9.6 20v-5.4h4.8V20"/></svg>';
const DROP_GLYPH =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 21s7-6.2 7-11a7 7 0 1 0-14 0c0 4.8 7 11 7 11ZM12 12.6a2.6 2.6 0 1 0 0-5.2 2.6 2.6 0 0 0 0 5.2Z"/></svg>';
const RIDER_GLYPH =
  '<div class="sv-rider-wrap"><span class="sv-rider-ring"></span><span class="sv-rider-dot"></span></div>';

const pickupIcon = L.divIcon({
  className: "",
  html: `<div class="sv-marker sv-marker--pickup">${STORE_GLYPH}</div>`,
  iconSize: [38, 38],
  iconAnchor: [19, 19],
});
const dropIcon = L.divIcon({
  className: "",
  html: `<div class="sv-marker sv-marker--drop">${DROP_GLYPH}</div>`,
  iconSize: [38, 38],
  iconAnchor: [19, 19],
});
const riderIcon = L.divIcon({
  className: "",
  html: RIDER_GLYPH,
  iconSize: [46, 46],
  iconAnchor: [23, 23],
});

/**
 * Live delivery map. Leaflet + OpenStreetMap tiles, a casing + main route line,
 * differentiated pickup/drop pins, a pulsing rider dot, and graceful handling
 * of tile failures. Route geometry comes from the server proxy.
 */
export default function DeliveryMap({ rider, pickup, drop, route, focus, recenterSignal }: Props) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const layersRef = useRef<{
    rider: L.Marker | null;
    pickup: L.Marker | null;
    drop: L.Marker | null;
    route: L.Polyline[];
  }>({ rider: null, pickup: null, drop: null, route: [] });
  const fittedKeyRef = useRef("");
  const latestRef = useRef({ rider, pickup, drop, route, focus });
  const [ready, setReady] = useState(false);
  const [tilesFailed, setTilesFailed] = useState(false);

  useEffect(() => {
    latestRef.current = { rider, pickup, drop, route, focus };
  });

  useEffect(() => {
    const container = containerRef.current;
    if (!container || mapRef.current) return;

    const map = L.map(container, {
      zoomControl: false,
      attributionControl: true,
      preferCanvas: true,
      minZoom: 10,
      maxZoom: 19,
    });
    map.attributionControl.setPrefix(false);
    map.setView([12.9719, 77.6412], 13);

    let tileErrors = 0;
    const tiles = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      crossOrigin: true,
      attribution:
        '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a>',
    });
    tiles.on("tileerror", () => {
      tileErrors += 1;
      if (tileErrors >= 4) setTilesFailed(true);
    });
    tiles.addTo(map);

    mapRef.current = map;
    const layers = layersRef.current;
    const initialTimer = window.setTimeout(() => map.invalidateSize(), 140);
    const observer = new ResizeObserver(() => map.invalidateSize());
    observer.observe(container);
    setReady(true);

    return () => {
      window.clearTimeout(initialTimer);
      observer.disconnect();
      map.remove();
      mapRef.current = null;
      layers.rider = null;
      layers.pickup = null;
      layers.drop = null;
      layers.route = [];
      fittedKeyRef.current = "";
    };
  }, []);

  const riderLat = rider?.lat ?? null;
  const riderLng = rider?.lng ?? null;
  const pickupLat = pickup?.lat ?? null;
  const pickupLng = pickup?.lng ?? null;
  const dropLat = drop?.lat ?? null;
  const dropLng = drop?.lng ?? null;
  const routeLength = route?.length ?? 0;
  const routeStart = route?.[0];
  const routeEnd = route?.[routeLength - 1];
  const routeKey = `${routeLength}:${routeStart?.[0] ?? ""},${routeStart?.[1] ?? ""},${routeEnd?.[0] ?? ""},${routeEnd?.[1] ?? ""}`;

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    const latest = latestRef.current;
    const layers = layersRef.current;

    for (const line of layers.route) map.removeLayer(line);
    layers.route = [];
    if (latest.route && latest.route.length > 1) {
      const casing = L.polyline(latest.route, {
        color: "#ffffff",
        weight: 9,
        opacity: 0.95,
        lineCap: "round",
        lineJoin: "round",
        interactive: false,
      });
      const main = L.polyline(latest.route, {
        color: "#0e4a3a",
        weight: 5,
        opacity: 0.92,
        lineCap: "round",
        lineJoin: "round",
        interactive: false,
      });
      casing.addTo(map);
      main.addTo(map);
      layers.route = [casing, main];
    }

    const place = (
      existing: L.Marker | null,
      point: MapPoint | null,
      icon: L.DivIcon,
      zIndexOffset: number,
    ): L.Marker | null => {
      if (!point) {
        if (existing) map.removeLayer(existing);
        return null;
      }
      if (existing) {
        existing.setLatLng([point.lat, point.lng]);
        existing.setZIndexOffset(zIndexOffset);
        return existing;
      }
      return L.marker([point.lat, point.lng], { icon, interactive: false, zIndexOffset }).addTo(map);
    };

    layers.pickup = place(layers.pickup, latest.pickup, pickupIcon, 400);
    layers.drop = place(layers.drop, latest.drop, dropIcon, 300);
    layers.rider = place(layers.rider, latest.rider, riderIcon, 700);
  }, [
    ready,
    riderLat,
    riderLng,
    pickupLat,
    pickupLng,
    dropLat,
    dropLng,
    routeKey,
    focus,
    recenterSignal,
  ]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    const latest = latestRef.current;
    const key = `${latest.focus ?? ""}|${pickupLat},${pickupLng}|${dropLat},${dropLng}|${recenterSignal}`;
    if (key === fittedKeyRef.current) return;
    fittedKeyRef.current = key;

    const target = latest.focus === "drop" ? latest.drop : latest.pickup;
    const points: [number, number][] = [];
    if (latest.rider) points.push([latest.rider.lat, latest.rider.lng]);
    if (target) {
      points.push([target.lat, target.lng]);
    } else {
      if (latest.pickup) points.push([latest.pickup.lat, latest.pickup.lng]);
      if (latest.drop) points.push([latest.drop.lat, latest.drop.lng]);
    }

    if (points.length === 1) {
      map.setView(points[0], 15, { animate: true });
    } else if (points.length > 1) {
      map.fitBounds(L.latLngBounds(points), {
        paddingTopLeft: L.point(44, 74),
        paddingBottomRight: L.point(44, 46),
        maxZoom: 16,
        animate: true,
        duration: 0.6,
      });
    }
  }, [ready, pickupLat, pickupLng, dropLat, dropLng, recenterSignal, riderLat, riderLng]);

  return (
    <div className="relative h-full w-full">
      <div ref={containerRef} className="h-full w-full" aria-label="Live delivery map" role="application" />
      {!ready ? <div className="sv-skeleton absolute inset-0 rounded-none" /> : null}
      {tilesFailed ? (
        <div className="pointer-events-none absolute inset-x-3 bottom-3 flex items-start gap-2 rounded-2xl bg-surface/95 px-3 py-2 text-[11px] font-medium leading-snug text-ink-soft shadow-float">
          <Icon name="alert" className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warn" />
          Map tiles are unavailable right now. Your route and pins are still shown from live data.
        </div>
      ) : null}
    </div>
  );
}
