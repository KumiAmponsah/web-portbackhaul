import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { MoonStar, Navigation, X } from "lucide-react";
import { Link } from "react-router-dom";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { useAuth } from "@/hooks/use-auth";
import { useRecordTripLocation, useTrips } from "@/hooks/use-trips";
import { relativeTime } from "@/lib/format";

/**
 * Shares the driver's location for their active trip from anywhere in the app,
 * not only while the trip page is open.
 *
 * Phones (iPhones most of all) pause a web page when the screen turns off or
 * the browser goes to the background, and no website can avoid that. To keep
 * sharing going this provider:
 *   - asks the browser to keep the screen on (Screen Wake Lock) while sharing;
 *   - offers a dark "driving mode" screen that saves battery with the screen on;
 *   - sends a fresh position as soon as the page is visible again;
 *   - keeps sharing through weak-signal errors. Only a refused permission stops it.
 */

const TRACKED_STATUSES = ["DRIVER_ACCEPTED", "DRIVER_ARRIVED", "LOADING", "LOADED", "IN_TRANSIT", "ARRIVED_DESTINATION"];
const MIN_MS_BETWEEN_PUSHES = 8_000;
const POLL_MS = 15_000;
const PAUSED_KEY = "pb-location-paused";

export type SharingState = "off" | "starting" | "active" | "weak" | "denied" | "unsupported";

interface LocationSharingValue {
  tripId: string | null;
  tripRef: string | null;
  state: SharingState;
  sharing: boolean;
  livePos: { lat: number; lng: number } | null;
  lastSentAt: number | null;
  screenKeptOn: boolean;
  pause: () => void;
  resume: () => void;
  drivingMode: boolean;
  setDrivingMode: (on: boolean) => void;
}

const LocationSharingContext = createContext<LocationSharingValue | null>(null);

// The Wake Lock API is not in every TypeScript DOM lib version yet.
interface WakeLockSentinelLike {
  released: boolean;
  release: () => Promise<void>;
  addEventListener: (type: "release", cb: () => void) => void;
}
type WakeLockNavigator = Navigator & { wakeLock?: { request: (type: "screen") => Promise<WakeLockSentinelLike> } };

function readPaused(): string[] {
  try {
    return JSON.parse(sessionStorage.getItem(PAUSED_KEY) ?? "[]") as string[];
  } catch {
    return [];
  }
}

export function LocationSharingProvider({ children }: { children: ReactNode }) {
  const { profile } = useAuth();
  const isDriver = profile?.role === "DRIVER";
  const { data: trips } = useTrips();
  const record = useRecordTripLocation();
  const recordRef = useRef(record.mutateAsync);
  recordRef.current = record.mutateAsync;

  const activeTrip = useMemo(
    () => (isDriver ? (trips ?? []).find((t) => TRACKED_STATUSES.includes(t.status)) ?? null : null),
    [isDriver, trips],
  );
  const tripId = activeTrip?.id ?? null;

  const [paused, setPaused] = useState<string[]>(readPaused);
  const sharing = Boolean(tripId) && !paused.includes(tripId ?? "");

  const [state, setState] = useState<SharingState>("off");
  const [livePos, setLivePos] = useState<{ lat: number; lng: number } | null>(null);
  const [lastSentAt, setLastSentAt] = useState<number | null>(null);
  const [screenKeptOn, setScreenKeptOn] = useState(false);
  const [drivingMode, setDrivingMode] = useState(false);
  const lastPushedAt = useRef(0);
  const pushing = useRef(false);

  const pause = useCallback(() => {
    if (!tripId) return;
    const next = Array.from(new Set([...readPaused(), tripId]));
    sessionStorage.setItem(PAUSED_KEY, JSON.stringify(next));
    setPaused(next);
  }, [tripId]);

  const resume = useCallback(() => {
    if (!tripId) return;
    const next = readPaused().filter((id) => id !== tripId);
    sessionStorage.setItem(PAUSED_KEY, JSON.stringify(next));
    setPaused(next);
  }, [tripId]);

  // Location watch.
  useEffect(() => {
    if (!sharing || !tripId) {
      setState("off");
      return;
    }
    if (!("geolocation" in navigator)) {
      setState("unsupported");
      return;
    }
    setState("starting");
    let stopped = false;

    const onSample = (position: GeolocationPosition, force = false) => {
      if (stopped) return;
      const { latitude, longitude, speed, heading, accuracy } = position.coords;
      setLivePos({ lat: latitude, lng: longitude });
      setState("active");

      const now = Date.now();
      if (pushing.current || (!force && now - lastPushedAt.current < MIN_MS_BETWEEN_PUSHES)) return;
      pushing.current = true;
      recordRef
        .current({
          tripId,
          lat: latitude,
          lng: longitude,
          speed: speed != null ? speed * 3.6 : null,
          heading: heading ?? null,
          accuracy: accuracy ?? null,
        })
        .then((saved) => {
          // Only count a position as sent once the server has it, so a failed send is retried.
          // false means the server skipped it (too soon after the last one): wait, but don't show it as sent.
          lastPushedAt.current = Date.now();
          if (saved) setLastSentAt(Date.now());
        })
        .catch((err: unknown) => console.warn("Location not sent, will retry", err))
        .finally(() => {
          pushing.current = false;
        });
    };

    const onError = (err: GeolocationPositionError) => {
      if (stopped) return;
      if (err.code === err.PERMISSION_DENIED) {
        setState("denied");
        toast.error("Location access is blocked. Allow location for this site in your phone settings to share your trip.");
        return;
      }
      // Timeouts and weak GPS are normal on the road: keep trying.
      setState("weak");
    };

    const watchId = navigator.geolocation.watchPosition((p) => onSample(p), onError, {
      enableHighAccuracy: true,
      maximumAge: 5_000,
      timeout: 30_000,
    });
    // Some phones stop calling watchPosition without saying why; ask directly as well.
    const poll = window.setInterval(() => {
      navigator.geolocation.getCurrentPosition((p) => onSample(p), onError, {
        enableHighAccuracy: true,
        maximumAge: 10_000,
        timeout: 20_000,
      });
    }, POLL_MS);

    // Back from the lock screen or another app: send a position straight away.
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      navigator.geolocation.getCurrentPosition((p) => onSample(p, true), onError, {
        enableHighAccuracy: true,
        maximumAge: 0,
        timeout: 20_000,
      });
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("pageshow", onVisible);
    window.addEventListener("online", onVisible);

    return () => {
      stopped = true;
      navigator.geolocation.clearWatch(watchId);
      window.clearInterval(poll);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("pageshow", onVisible);
      window.removeEventListener("online", onVisible);
    };
  }, [sharing, tripId]);

  // Keep the screen on while sharing. The browser drops the lock whenever the
  // page is hidden, so it is asked for again each time the page comes back.
  useEffect(() => {
    const nav = navigator as WakeLockNavigator;
    if (!sharing || !nav.wakeLock) {
      setScreenKeptOn(false);
      return;
    }
    let lock: WakeLockSentinelLike | null = null;
    let cancelled = false;

    const acquire = async () => {
      if (cancelled || document.visibilityState !== "visible" || (lock && !lock.released)) return;
      try {
        lock = await nav.wakeLock!.request("screen");
        if (cancelled) {
          void lock.release();
          return;
        }
        setScreenKeptOn(true);
        lock.addEventListener("release", () => setScreenKeptOn(false));
      } catch {
        setScreenKeptOn(false);
      }
    };

    void acquire();
    const onVisible = () => void acquire();
    document.addEventListener("visibilitychange", onVisible);
    // iOS only grants the lock after a tap, so try again on the next one.
    document.addEventListener("click", onVisible);
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVisible);
      document.removeEventListener("click", onVisible);
      if (lock && !lock.released) void lock.release();
      setScreenKeptOn(false);
    };
  }, [sharing]);

  useEffect(() => {
    if (!sharing) setDrivingMode(false);
  }, [sharing]);

  const value = useMemo<LocationSharingValue>(
    () => ({
      tripId,
      tripRef: activeTrip?.trip_ref ?? null,
      state,
      sharing,
      livePos,
      lastSentAt,
      screenKeptOn,
      pause,
      resume,
      drivingMode,
      setDrivingMode,
    }),
    [tripId, activeTrip?.trip_ref, state, sharing, livePos, lastSentAt, screenKeptOn, pause, resume, drivingMode],
  );

  return (
    <LocationSharingContext.Provider value={value}>
      {children}
      {drivingMode ? <DrivingModeOverlay /> : null}
    </LocationSharingContext.Provider>
  );
}

export function useLocationSharing(): LocationSharingValue | null {
  return useContext(LocationSharingContext);
}

function useNow(intervalMs: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(id);
  }, [intervalMs]);
  return now;
}

function stateText(state: SharingState): string {
  switch (state) {
    case "starting":
      return "Finding your location…";
    case "active":
      return "Sharing your location";
    case "weak":
      return "Weak GPS signal: still trying";
    case "denied":
      return "Location access is blocked";
    case "unsupported":
      return "This device cannot share location";
    default:
      return "Location sharing is off";
  }
}

/** Thin bar shown on every driver screen while a trip is being shared. */
export function LocationSharingBar() {
  const ctx = useLocationSharing();
  useNow(15_000);
  if (!ctx?.tripId) return null;
  const { state, sharing, lastSentAt, tripId, tripRef, resume, setDrivingMode, screenKeptOn } = ctx;
  const bad = state === "denied" || state === "unsupported" || !sharing;

  return (
    <div
      className={`sticky top-16 z-20 flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2 text-sm ${
        bad ? "bg-status-pending-bg text-status-pending" : "bg-primary text-primary-foreground"
      }`}
      role="status"
    >
      <Navigation className={`h-4 w-4 shrink-0 ${sharing && state === "active" ? "animate-pulse" : ""}`} aria-hidden />
      <Link to={`/app/driver/trip/${tripId}`} className="font-semibold underline-offset-2 hover:underline">
        {tripRef}
      </Link>
      <span className="min-w-0 flex-1 truncate">
        {stateText(sharing ? state : "off")}
        {sharing && lastSentAt ? ` · sent ${relativeTime(new Date(lastSentAt).toISOString())}` : ""}
        {sharing && !screenKeptOn ? " · keep this screen on" : ""}
      </span>
      {sharing ? (
        <Button size="sm" variant="secondary" className="h-7" onClick={() => setDrivingMode(true)}>
          <MoonStar className="mr-1.5 h-3.5 w-3.5" aria-hidden />
          Driving mode
        </Button>
      ) : (
        <Button size="sm" variant="secondary" className="h-7" onClick={resume}>
          Share location
        </Button>
      )}
    </div>
  );
}

/** Near-black full screen: keeps the page alive (and the GPS running) while using little battery. */
function DrivingModeOverlay() {
  const ctx = useLocationSharing();
  useNow(5_000);
  if (!ctx) return null;
  const { state, lastSentAt, tripRef, setDrivingMode, screenKeptOn } = ctx;

  return (
    <div className="fixed inset-0 z-[100] flex flex-col items-center justify-center gap-6 bg-black p-8 text-center text-neutral-400">
      <Navigation className={`h-10 w-10 ${state === "active" ? "text-emerald-500" : "text-amber-500"}`} aria-hidden />
      <div className="space-y-2">
        <p className="text-lg font-semibold text-neutral-200">{tripRef} · {stateText(state)}</p>
        <p className="text-sm">
          {lastSentAt ? `Last sent ${relativeTime(new Date(lastSentAt).toISOString())}` : "Waiting for the first position…"}
        </p>
        <p className="mx-auto max-w-xs text-sm">
          {screenKeptOn
            ? "Leave this screen on and PortBackhaul open. Plug the phone into the charger."
            : "Your phone may lock the screen. Set Auto-Lock to “Never” while driving, and keep PortBackhaul open."}
        </p>
      </div>
      <button
        type="button"
        onClick={() => setDrivingMode(false)}
        className="mt-4 inline-flex items-center gap-2 rounded-full border border-neutral-700 px-5 py-2.5 text-sm text-neutral-300"
      >
        <X className="h-4 w-4" aria-hidden /> Exit driving mode
      </button>
    </div>
  );
}
