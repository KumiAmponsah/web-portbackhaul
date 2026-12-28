import mapboxgl from "mapbox-gl";
import "mapbox-gl/dist/mapbox-gl.css";
import { useEffect, useRef, useState } from "react";
import { AlertTriangle, Navigation, Truck } from "lucide-react";

import { formatDuration } from "@/hooks/use-route";
import { relativeTime } from "@/lib/format";
import { cn } from "@/lib/utils";

const MAPBOX_TOKEN = import.meta.env.VITE_MAPBOX_TOKEN as string | undefined;
/** A position older than this is shown as out of date. */
const STALE_AFTER_MS = 5 * 60_000;

export interface MapPoint {
  lat: number;
  lng: number;
  label?: string;
}

export interface DriverInfo {
  name: string;
  phone?: string;
  truckReg?: string;
  truckType?: string;
}

interface RouteMapProps {
  pickup: MapPoint | null;
  destination: MapPoint | null;
  trail?: MapPoint[];
  current?: MapPoint | null;
  routeGeometry?: [number, number][] | null;
  routeDistanceKm?: number | null;
  routeDurationMin?: number | null;
  /** Where the truck is heading now: the pickup point before loading, the destination after. */
  heading?: "pickup" | "destination";
  lastUpdated?: string | null;
  driver?: DriverInfo | null;
  className?: string;
  height?: number;
}

type LineCoords = [number, number][];

function kmBetween(a: MapPoint, b: MapPoint): number {
  const R = 6371;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos((a.lat * Math.PI) / 180) * Math.cos((b.lat * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** Rough minutes to go: straight-line distance, a road factor, and the route's average speed (or 40 km/h). */
function estimateMinutes(from: MapPoint, to: MapPoint, distanceKm?: number | null, durationMin?: number | null) {
  const roadKm = kmBetween(from, to) * 1.3;
  const kmh = distanceKm && durationMin ? Math.min(80, Math.max(20, (distanceKm / durationMin) * 60)) : 40;
  return Math.max(1, Math.round((roadKm / kmh) * 60));
}

function lineFeature(coordinates: LineCoords): GeoJSON.Feature<GeoJSON.LineString> {
  return { type: "Feature", properties: {}, geometry: { type: "LineString", coordinates } };
}

export function RouteMap({
  pickup,
  destination,
  trail = [],
  current,
  routeGeometry,
  routeDistanceKm,
  routeDurationMin,
  heading = "destination",
  lastUpdated,
  driver,
  className,
  height = 400,
}: RouteMapProps) {
  const container = useRef<HTMLDivElement>(null);
  const map = useRef<mapboxgl.Map | null>(null);
  const [ready, setReady] = useState(false);
  const pickupMarker = useRef<mapboxgl.Marker | null>(null);
  const destinationMarker = useRef<mapboxgl.Marker | null>(null);
  const truckMarker = useRef<mapboxgl.Marker | null>(null);
  const fitted = useRef(false);
  const [, setTick] = useState(0);

  // Re-render every 30s so "last seen" and the stale warning stay current.
  useEffect(() => {
    const id = window.setInterval(() => setTick((n) => n + 1), 30_000);
    return () => window.clearInterval(id);
  }, []);

  // Create the map once.
  useEffect(() => {
    if (!MAPBOX_TOKEN || !container.current) return;
    mapboxgl.accessToken = MAPBOX_TOKEN;
    const start = current ?? pickup ?? destination ?? { lng: -0.1869, lat: 5.6037 };
    const instance = new mapboxgl.Map({
      container: container.current,
      style: "mapbox://styles/mapbox/streets-v12",
      center: [start.lng, start.lat],
      zoom: 11,
      attributionControl: false,
    });
    instance.addControl(new mapboxgl.NavigationControl({ showCompass: false }), "top-left");
    // Shows the person's own position, only when they tap it.
    instance.addControl(
      new mapboxgl.GeolocateControl({ positionOptions: { enableHighAccuracy: true }, showAccuracyCircle: true }),
      "top-left",
    );
    instance.on("load", () => {
      instance.addSource("route", { type: "geojson", data: lineFeature([]) });
      instance.addLayer({
        id: "route-line",
        type: "line",
        source: "route",
        layout: { "line-join": "round", "line-cap": "round" },
        paint: { "line-color": "#1B263B", "line-width": 4, "line-opacity": 0.45 },
      });
      instance.addSource("trail", { type: "geojson", data: lineFeature([]) });
      instance.addLayer({
        id: "trail-line",
        type: "line",
        source: "trail",
        layout: { "line-join": "round", "line-cap": "round" },
        paint: { "line-color": "#2563eb", "line-width": 4 },
      });
      instance.addSource("truck-to-pickup", { type: "geojson", data: lineFeature([]) });
      instance.addLayer({
        id: "truck-to-pickup-line",
        type: "line",
        source: "truck-to-pickup",
        layout: { "line-join": "round", "line-cap": "round" },
        paint: { "line-color": "#10b981", "line-width": 3, "line-dasharray": [2, 2] },
      });
      setReady(true);
    });
    map.current = instance;
    return () => {
      instance.remove();
      map.current = null;
      pickupMarker.current = null;
      destinationMarker.current = null;
      truckMarker.current = null;
      fitted.current = false;
      setReady(false);
    };
    // The map is created once; the effects below keep it in step with the props.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const pickupKey = pickup ? `${pickup.lat},${pickup.lng}` : "";
  const destinationKey = destination ? `${destination.lat},${destination.lng}` : "";
  const currentKey = current ? `${current.lat},${current.lng}` : "";
  const trailKey = trail.length ? `${trail.length}:${trail[trail.length - 1].lat},${trail[trail.length - 1].lng}` : "";
  const routeKey = routeGeometry?.length ? `${routeGeometry.length}:${routeGeometry[0].join(",")}` : "";

  // Pickup and destination pins; fit both on screen the first time.
  useEffect(() => {
    const m = map.current;
    if (!m || !ready) return;
    pickupMarker.current?.remove();
    destinationMarker.current?.remove();
    pickupMarker.current = pickup ? new mapboxgl.Marker({ color: "#10b981" }).setLngLat([pickup.lng, pickup.lat]).addTo(m) : null;
    destinationMarker.current = destination
      ? new mapboxgl.Marker({ color: "#1B263B" }).setLngLat([destination.lng, destination.lat]).addTo(m)
      : null;
    if (!fitted.current && pickup && destination && !current) {
      const bounds = new mapboxgl.LngLatBounds([pickup.lng, pickup.lat], [pickup.lng, pickup.lat]).extend([
        destination.lng,
        destination.lat,
      ]);
      m.fitBounds(bounds, { padding: 48, duration: 0, maxZoom: 13 });
      fitted.current = true;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, pickupKey, destinationKey]);

  useEffect(() => {
    const m = map.current;
    if (!m || !ready) return;
    (m.getSource("route") as mapboxgl.GeoJSONSource | undefined)?.setData(lineFeature(routeGeometry ?? []));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, routeKey]);

  useEffect(() => {
    const m = map.current;
    if (!m || !ready) return;
    (m.getSource("trail") as mapboxgl.GeoJSONSource | undefined)?.setData(
      lineFeature(trail.map((p) => [p.lng, p.lat] as [number, number])),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, trailKey]);

  // Truck marker: move it rather than re-creating it.
  useEffect(() => {
    const m = map.current;
    if (!m || !ready) return;
    if (!current) {
      truckMarker.current?.remove();
      truckMarker.current = null;
      return;
    }
    if (truckMarker.current) {
      truckMarker.current.setLngLat([current.lng, current.lat]);
    } else {
      const el = document.createElement("div");
      el.innerHTML = `
        <div style="display:flex;height:44px;width:44px;align-items:center;justify-content:center;border-radius:9999px;background:#1B263B;color:#fff;border:4px solid #fff;box-shadow:0 4px 12px rgba(0,0,0,.25)">
          <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
            <rect x="1" y="3" width="15" height="13"></rect><polygon points="16 8 20 8 23 11 23 16 16 16 16 8"></polygon>
            <circle cx="5.5" cy="18.5" r="2.5"></circle><circle cx="18.5" cy="18.5" r="2.5"></circle>
          </svg>
        </div>`;
      truckMarker.current = new mapboxgl.Marker(el).setLngLat([current.lng, current.lat]).addTo(m);
    }
    (m.getSource("truck-to-pickup") as mapboxgl.GeoJSONSource | undefined)?.setData(
      lineFeature(heading === "pickup" && pickup ? [[current.lng, current.lat], [pickup.lng, pickup.lat]] : []),
    );
    m.easeTo({ center: [current.lng, current.lat], duration: 1500, zoom: Math.max(m.getZoom(), 12) });
    fitted.current = true;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, currentKey, heading, pickupKey]);

  if (!MAPBOX_TOKEN) {
    return (
      <div
        className={cn("flex items-center justify-center rounded-lg border border-dashed border-border bg-muted p-4 text-center", className)}
        style={{ height }}
      >
        <p className="text-sm text-muted-foreground">
          The map is not set up yet (VITE_MAPBOX_TOKEN is missing).
          {current ? ` Last position: ${current.lat.toFixed(5)}, ${current.lng.toFixed(5)}` : ""}
        </p>
      </div>
    );
  }

  const target = heading === "pickup" ? pickup : destination;
  const eta = current && target ? estimateMinutes(current, target, routeDistanceKm, routeDurationMin) : null;
  const ageMs = lastUpdated ? Date.now() - new Date(lastUpdated).getTime() : null;
  const stale = ageMs !== null && ageMs > STALE_AFTER_MS;

  return (
    <div className={cn("relative overflow-hidden rounded-lg border border-border shadow-sm", className)} style={{ height }}>
      <div ref={container} className="h-full w-full" />

      {current && driver ? (
        <div className="absolute bottom-4 left-4 right-4 z-10 mx-auto max-w-sm rounded-xl border border-border bg-card/95 p-4 shadow-xl backdrop-blur">
          <div className="flex items-start gap-4">
            <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
              <Truck className="h-6 w-6" />
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-bold text-foreground">
                {heading === "pickup" ? "Driver is coming to pickup" : "Cargo is on the way"}
              </p>
              <p className="mt-0.5 truncate text-xs text-muted-foreground">
                {driver.truckReg || "Truck"} · {driver.name}
              </p>
            </div>
            {eta !== null && !stale ? (
              <div className="text-right">
                <p className="text-lg font-extrabold text-primary">~{formatDuration(eta)}</p>
                <p className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">Estimate</p>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      {lastUpdated ? (
        <div
          className={cn(
            "absolute right-3 top-3 flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium shadow-sm backdrop-blur",
            stale ? "border-status-pending/40 bg-status-pending-bg text-status-pending" : "border-border bg-card/90",
          )}
        >
          {stale ? (
            <>
              <AlertTriangle className="h-3.5 w-3.5" />
              Last seen {relativeTime(lastUpdated)}
            </>
          ) : (
            <>
              <Navigation className="h-3.5 w-3.5 animate-pulse text-primary" />
              Live · {relativeTime(lastUpdated)}
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}
