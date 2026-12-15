"use client";
import { useEffect, useRef } from "react";
import type * as Leaflet from "leaflet";
import "leaflet/dist/leaflet.css";
import { Icon } from "@/components/ui";

export type MapMarker = {
  id: string;
  lat: number;
  lng: number;
  kind: "rider" | "restaurant" | "customer" | "rider-stale" | "pending";
  label?: string;
  heading?: number;        // degrees 0-360 clockwise from north
  speedMps?: number;       // meters per second
  accuracyM?: number;      // meters
  breadcrumb?: [number, number][]; // path history (newest last), overrides internal breadcrumb
  sequence?: number;       // stop sequence number for batch deliveries (1, 2, ...)
  staleSeconds?: number;   // age of the rider fix in seconds (null = live)
};

export type MapCircle = { lat: number; lng: number; radiusM: number; color?: string };

export type MapGeofence =
  | { kind: "circle"; lat: number; lng: number; radiusM: number; color?: string; label?: string }
  | { kind: "polygon"; points: [number, number][]; color?: string; label?: string };

const COLORS: Record<MapMarker["kind"], string> = { rider: "#0f9d63", "rider-stale": "#9aa3b2", restaurant: "#ff4d1c", customer: "#0b1220", pending: "#c77700" };
const GLYPH: Record<MapMarker["kind"], string> = { rider: "➤", "rider-stale": "●", restaurant: "R", customer: "C", pending: "!" };

/** Color the accuracy circle by GPS quality. */
function accuracyColor(m: number): string {
  if (m <= 40) return "#0f9d63";   // green – good
  if (m <= 90) return "#e8a33d";   // amber – fair
  return "#d92d3a";                // red – poor
}

function speedText(speedMps?: number): string {
  if (speedMps == null || !Number.isFinite(speedMps)) return "—";
  return `${Math.round(speedMps * 3.6)} km/h`;
}

/** Build the rotated div-icon HTML. The outer pin rotates with heading; the inner glyph counter-rotates to stay upright. */
function iconHtml(m: MapMarker): string {
  const color = COLORS[m.kind];
  // Batch customer stops show their sequence number instead of a letter.
  const glyph = m.kind === "rider" && m.heading != null ? "➤" : m.sequence != null ? String(m.sequence) : GLYPH[m.kind];
  const heading = m.heading != null ? `rotate(${Math.round(m.heading)}deg)` : "";
  const counter = m.heading != null ? `rotate(${-Math.round(m.heading)}deg)` : "";
  const pulse = m.kind === "rider" ? "sv-pulse" : "";
  const size = m.sequence != null ? 28 : 30;
  const anchor = m.sequence != null ? 14 : 15;
  return `<div class="sv-pin ${pulse}" style="background:${color};width:${size}px;height:${size}px;border-radius:50%;position:relative;${heading};box-shadow:0 2px 6px rgba(0,0,0,0.25)"><span style="color:#fff;position:absolute;left:50%;top:50%;transform:translate(-50%,-50%) ${counter};display:block;font-weight:800;font-size:${m.sequence != null ? 13 : 12}px;line-height:1">${glyph}</span></div>`;
}

export default function MapView({ markers, lines = [], highlightLines = [], circles = [], geofences = [], height = 260, tileUrl, theme = "light", offline = false, className = "", fit = true }: {
  markers: MapMarker[]; lines?: [number, number][][]; highlightLines?: [number, number][][]; circles?: MapCircle[]; geofences?: MapGeofence[]; height?: number | string;
  tileUrl?: string; theme?: "light" | "dark"; offline?: boolean; className?: string; fit?: boolean;
}) {
  const el = useRef<HTMLDivElement>(null);
  const state = useRef<{ L: typeof Leaflet; map: Leaflet.Map; layer: Leaflet.LayerGroup; fitted: boolean; overlays: Leaflet.Layer[] } | null>(null);
  /** Currently rendered (interpolated) marker positions. */
  const display = useRef<MapMarker[]>([]);
  /** Internal breadcrumb history per rider id (newest last). */
  const breadcrumbs = useRef<Map<string, [number, number][]>>(new Map());
  /** Active interpolation animation. */
  const anim = useRef<{ frame: number | null; start: number; duration: number; from: MapMarker[]; to: MapMarker[] } | null>(null);

  useEffect(() => {
    let dead = false;
    (async () => {
      const L = (await import("leaflet")).default;
      if (dead || !el.current || state.current) return;
      const map = L.map(el.current, { zoomControl: false, attributionControl: true }).setView([21.7051, 72.9959], 13);
      const defaultTile = theme === "dark"
        ? "https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png"
        : "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
      const defaultAttr = theme === "dark"
        ? "© OpenStreetMap contributors © CARTO"
        : "© OpenStreetMap contributors";
      L.tileLayer(tileUrl ?? defaultTile, { maxZoom: 19, attribution: defaultAttr }).addTo(map);
      L.control.zoom({ position: "bottomright" }).addTo(map);
      state.current = { L, map, layer: L.layerGroup().addTo(map), fitted: false, overlays: [] };
      display.current = markers;
      draw();
    })();
    return () => { dead = true; if (anim.current?.frame) cancelAnimationFrame(anim.current.frame); state.current?.map.remove(); state.current = null; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function clearOverlays() {
    const s = state.current;
    if (!s) return;
    for (const o of s.overlays) s.layer.removeLayer(o);
    s.overlays = [];
  }

  /** Advance all rider breadcrumbs by one sampled point, capping history length. */
  function recordBreadcrumb(m: MapMarker) {
    if (m.kind !== "rider") return;
    const existing = breadcrumbs.current.get(m.id) ?? [];
    const last = existing[existing.length - 1];
    // Only append when the point meaningfully moved (> 2 m) to avoid redundant history.
    if (last && Math.abs(last[0] - m.lat) < 0.000018 && Math.abs(last[1] - m.lng) < 0.000018) return;
    existing.push([m.lat, m.lng]);
    if (existing.length > 40) existing.shift();
    breadcrumbs.current.set(m.id, existing);
  }

  function draw() {
    const s = state.current;
    if (!s) return;
    const { L, map, layer } = s;
    layer.clearLayers();
    clearOverlays();
    const pts: [number, number][] = [];

    for (const c of circles) {
      L.circle([c.lat, c.lng], { radius: c.radiusM, color: c.color ?? "#2457d6", weight: 1.5, fillOpacity: 0.05, dashArray: "4 6" }).addTo(layer);
    }
    for (const g of geofences) {
      if (g.kind === "circle") {
        L.circle([g.lat, g.lng], { radius: g.radiusM, color: g.color ?? "#2457d6", weight: 2, fillOpacity: 0.08, dashArray: "5 5" }).addTo(layer);
        if (g.label) {
          const lbl = L.marker([g.lat, g.lng], { icon: L.divIcon({ className: "", iconSize: [1, 1], iconAnchor: [0.5, 0.5], html: "" }) }).addTo(layer);
          lbl.bindTooltip(g.label, { permanent: false, direction: "top" });
          s.overlays.push(lbl);
        }
      } else if (g.kind === "polygon" && g.points.length >= 3) {
        const poly = L.polygon(g.points, { color: g.color ?? "#2457d6", weight: 2, fillOpacity: 0.1, dashArray: "5 5" }).addTo(layer);
        s.overlays.push(poly);
      }
    }
    for (const l of lines) L.polyline(l, { color: "#0b1220", weight: 3, opacity: 0.55, dashArray: "2 8" }).addTo(layer);
    for (const l of highlightLines) L.polyline(l, { color: "#0f9d63", weight: 5, opacity: 0.95 }).addTo(layer);

    const toDraw = display.current.length ? display.current : markers;
    for (const m of toDraw) {
      // Stale rider fixes render as gray "rider-stale" markers.
      const renderKind = m.kind === "rider" && m.staleSeconds != null && m.staleSeconds > 90 ? "rider-stale" : m.kind;
      // Internal breadcrumb (unless caller supplied one).
      const bc = m.breadcrumb ?? (m.kind === "rider" ? breadcrumbs.current.get(m.id) : undefined);
      if (m.kind === "rider") recordBreadcrumb(m);
      if (bc && bc.length >= 2) {
        const poly = L.polyline(bc, { color: COLORS[renderKind], weight: 2.5, opacity: 0.5, dashArray: "6 8" });
        poly.addTo(layer);
        s.overlays.push(poly);
      }

      const mk = L.marker([m.lat, m.lng], { icon: L.divIcon({ className: "", iconSize: [30, 30], iconAnchor: [15, 15], html: iconHtml({ ...m, kind: renderKind }) }) }).addTo(layer);
      const parts = [m.label, m.speedMps != null ? speedText(m.speedMps) : null, m.accuracyM != null ? `±${m.accuracyM}m` : null, m.staleSeconds != null ? `stale ${m.staleSeconds}s` : null].filter(Boolean);
      if (parts.length) mk.bindTooltip(parts.join(" · "), { direction: "top", offset: [0, -16] });
      pts.push([m.lat, m.lng]);

      // Accuracy circle around the rider (only for live fixes).
      if (m.kind === "rider" && m.staleSeconds == null && m.accuracyM != null && m.accuracyM > 0) {
        const acc = L.circle([m.lat, m.lng], { radius: m.accuracyM, color: accuracyColor(m.accuracyM), weight: 1, fillOpacity: 0.12, dashArray: "6 4" });
        acc.addTo(layer);
        s.overlays.push(acc);
      }
    }

    if (fit && pts.length && !s.fitted) {
      if (pts.length === 1) map.setView(pts[0], 15);
      else map.fitBounds(pts, { padding: [36, 36], maxZoom: 16 });
      s.fitted = true;
    }
  }

  /** Start a smooth interpolation from current display positions to the new target markers. */
  function startInterpolation(from: MapMarker[], to: MapMarker[]) {
    if (anim.current?.frame) cancelAnimationFrame(anim.current.frame);
    const duration = 700; // ms – smooth but responsive
    anim.current = { frame: null, start: Date.now(), duration, from, to };
    tick();
  }

  function tick() {
    const a = anim.current;
    const s = state.current;
    if (!a || !s) return;
    const elapsed = Date.now() - a.start;
    const t = Math.min(1, elapsed / a.duration);

    const interpolated = a.to.map((m) => {
      const prev = a.from.find((f) => f.id === m.id);
      if (!prev || (prev.lat === m.lat && prev.lng === m.lng)) return m;
      const lat = prev.lat + (m.lat - prev.lat) * t;
      const lng = prev.lng + (m.lng - prev.lng) * t;
      return { ...m, lat, lng };
    });
    display.current = interpolated;
    draw();

    if (t < 1) {
      a.frame = requestAnimationFrame(tick);
    } else {
      anim.current = null;
      display.current = a.to;
      draw();
    }
  }

  useEffect(() => {
    const s = state.current;
    if (!s) return;
    const current = display.current.length ? display.current : markers;
    const changed = markers.some((m) => {
      const c = current.find((x) => x.id === m.id);
      return !c || c.lat !== m.lat || c.lng !== m.lng;
    }) || markers.length !== current.length;

    if (changed && !anim.current) {
      startInterpolation(current, markers);
    } else if (!changed && !anim.current) {
      display.current = markers;
      draw();
      setTimeout(() => s.map.invalidateSize(), 50);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [markers, lines, circles]);

  return (
    <div ref={el} style={{ height }} className={`z-0 w-full overflow-hidden rounded-2xl relative ${className}`}>
      {offline && (
        <div className="absolute inset-0 flex items-center justify-center bg-white/80 backdrop-blur-sm z-10 rounded-2xl">
          <div className="flex flex-col items-center gap-2 text-ink-3">
            <Icon name="wifi" size={32} />
            <div className="text-sm font-medium">Offline — showing last known position</div>
          </div>
        </div>
      )}
    </div>
  );
}
