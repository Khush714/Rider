"use client";
import { useEffect, useRef } from "react";
import type * as Leaflet from "leaflet";
import "leaflet/dist/leaflet.css";

export type MapMarker = { id: string; lat: number; lng: number; kind: "rider" | "restaurant" | "customer" | "rider-stale" | "pending"; label?: string };
export type MapCircle = { lat: number; lng: number; radiusM: number; color?: string };

const COLORS: Record<MapMarker["kind"], string> = { rider: "#0f9d63", "rider-stale": "#9aa3b2", restaurant: "#ff4d1c", customer: "#0b1220", pending: "#c77700" };
const GLYPH: Record<MapMarker["kind"], string> = { rider: "●", "rider-stale": "●", restaurant: "R", customer: "C", pending: "!" };

/** Leaflet map. Tile source is configurable (MAP_TILE_URL) – swap to Google/MapTiler/Stadia in production (see docs/DEPLOYMENT.md). */
export default function MapView({ markers, lines = [], circles = [], height = 260, tileUrl, className = "", fit = true }: {
  markers: MapMarker[]; lines?: [number, number][][]; circles?: MapCircle[]; height?: number | string; tileUrl?: string; className?: string; fit?: boolean;
}) {
  const el = useRef<HTMLDivElement>(null);
  const state = useRef<{ L: typeof Leaflet; map: Leaflet.Map; layer: Leaflet.LayerGroup; fitted: boolean } | null>(null);

  useEffect(() => {
    let dead = false;
    (async () => {
      const L = (await import("leaflet")).default;
      if (dead || !el.current || state.current) return;
      const map = L.map(el.current, { zoomControl: false, attributionControl: true }).setView([21.7051, 72.9959], 13);
      L.tileLayer(tileUrl ?? "https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: "© OpenStreetMap contributors" }).addTo(map);
      L.control.zoom({ position: "bottomright" }).addTo(map);
      state.current = { L, map, layer: L.layerGroup().addTo(map), fitted: false };
      draw();
    })();
    return () => { dead = true; state.current?.map.remove(); state.current = null; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function draw() {
    const s = state.current;
    if (!s) return;
    const { L, map, layer } = s;
    layer.clearLayers();
    const pts: [number, number][] = [];
    for (const c of circles) L.circle([c.lat, c.lng], { radius: c.radiusM, color: c.color ?? "#2457d6", weight: 1.5, fillOpacity: 0.05, dashArray: "4 6" }).addTo(layer);
    for (const l of lines) L.polyline(l, { color: "#0b1220", weight: 3, opacity: 0.55, dashArray: "2 8" }).addTo(layer);
    for (const m of markers) {
      const color = COLORS[m.kind];
      const icon = L.divIcon({
        className: "",
        iconSize: [28, 28],
        iconAnchor: [14, 14],
        html: `<div class="sv-pin ${m.kind === "rider" ? "sv-pulse" : ""}" style="background:${color};color:${color};position:relative"><span style="color:#fff">${GLYPH[m.kind]}</span></div>`,
      });
      const mk = L.marker([m.lat, m.lng], { icon }).addTo(layer);
      if (m.label) mk.bindTooltip(m.label, { direction: "top", offset: [0, -12] });
      pts.push([m.lat, m.lng]);
    }
    if (fit && pts.length && !s.fitted) {
      if (pts.length === 1) map.setView(pts[0], 15);
      else map.fitBounds(pts, { padding: [36, 36], maxZoom: 16 });
      s.fitted = true;
    }
  }

  useEffect(() => {
    const s = state.current;
    if (s) { draw(); setTimeout(() => s.map.invalidateSize(), 50); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [markers, lines, circles]);

  return <div ref={el} style={{ height }} className={`z-0 w-full overflow-hidden rounded-2xl ${className}`} />;
}
