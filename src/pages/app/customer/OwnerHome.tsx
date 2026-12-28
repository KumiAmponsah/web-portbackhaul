import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, ArrowRight, CheckCircle2, CreditCard, MapPin, Navigation, Package, Phone, Send, Truck, User } from "lucide-react";
import { useMemo } from "react";
import { Link } from "react-router-dom";

import { OpenRefunds } from "@/components/app/TripCancellation";
import { TripProgress } from "@/components/app/TripProgress";
import { EmptyState } from "@/components/EmptyState";
import { PageHeader } from "@/components/PageHeader";
import { QueryErrorState } from "@/components/QueryErrorState";
import { Seo } from "@/components/Seo";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hooks/use-auth";
import { useShipments, type Shipment } from "@/hooks/use-shipments";
import { useTripIncidents, useTripPeople } from "@/hooks/use-transport";
import { useTripPaymentView } from "@/hooks/use-trip-payment";
import { useTrips, type Trip } from "@/hooks/use-trips";
import { supabase } from "@/integrations/supabase/client";
import { formatGhs, relativeTime } from "@/lib/format";

const ACTIVE_TRIP = ["ASSIGNED", "DRIVER_ACCEPTED", "DRIVER_ARRIVED", "LOADING", "LOADED", "IN_TRANSIT", "ARRIVED_DESTINATION"];
const CLOSED_SHIPMENT = ["DELIVERED", "COMPLETED", "CANCELLED"];
const STALE_AFTER_MS = 15 * 60_000;

/** Cargo owner home: where the goods are, who is carrying them, and what is owed. */
export default function OwnerHome() {
  const { profile } = useAuth();
  const { data: shipments, isLoading, isError, error, refetch } = useShipments();
  const { data: trips } = useTrips();

  const tripByShipment = useMemo(() => {
    const map = new Map<string, Trip>();
    for (const trip of trips ?? []) if (ACTIVE_TRIP.includes(trip.status) && !map.has(trip.shipment_id)) map.set(trip.shipment_id, trip);
    return map;
  }, [trips]);

  const open = (shipments ?? []).filter((s) => !CLOSED_SHIPMENT.includes(s.status));
  const moving = open.filter((s) => tripByShipment.has(s.id));
  const waiting = open.filter((s) => !tripByShipment.has(s.id));
  const delivered = (shipments ?? []).filter((s) => ["DELIVERED", "COMPLETED"].includes(s.status)).length;

  return (
    <div className="mx-auto w-full max-w-[1000px] animate-fade space-y-7">
      <Seo title="Track my cargo · PortBackhaul" description="Follow your goods from origin to destination." path="/app/owner" noIndex />
      <PageHeader
        eyebrow="Cargo owner"
        title="Track my cargo"
        subtitle={profile?.company_name || profile?.full_name || undefined}
        meta={delivered > 0 ? <Link to="/app/owner/completed" className="hover:text-foreground hover:underline">{delivered} delivered</Link> : null}
      />

      <OpenRefunds />

      {isError ? (
        <div className="panel">
          <QueryErrorState error={error} onRetry={() => void refetch()} subject="your cargo" compact />
        </div>
      ) : isLoading ? (
        <div className="panel p-6 text-sm text-muted-foreground">Loading your cargo…</div>
      ) : open.length === 0 ? (
        <div className="panel">
          <EmptyState
            icon={Package}
            title="No cargo to track right now"
            description={`Ask your clearing agent to share tracking with ${profile?.email ?? "your email address"}. Your cargo, the driver and the live map then show here.`}
            action={
              <Button asChild variant="outline">
                <Link to="/app/owner/send-cargo">
                  <Send className="mr-2 h-4 w-4" />
                  Send cargo to my agent
                </Link>
              </Button>
            }
          />
        </div>
      ) : null}

      {moving.length > 0 ? (
        <section>
          <h2 className="eyebrow mb-3">With a driver ({moving.length})</h2>
          <div className="space-y-4">
            {moving.map((s) => (
              <TrackedCargo key={s.id} shipment={s} trip={tripByShipment.get(s.id)!} />
            ))}
          </div>
        </section>
      ) : null}

      {waiting.length > 0 ? (
        <section>
          <h2 className="eyebrow mb-3">Waiting for a truck ({waiting.length})</h2>
          <div className="panel divide-y divide-border">
            {waiting.map((s) => (
              <Link key={s.id} to={`/app/shipments/${s.id}`} className="flex flex-wrap items-center justify-between gap-3 px-5 py-4 hover:bg-muted/40">
                <div className="min-w-0">
                  <p className="font-mono text-sm font-bold">{s.cargo_ref}</p>
                  <p className="text-sm text-muted-foreground">
                    {s.description} · {s.pickup_location_text ?? "—"} → {s.destination_city ?? "—"}
                  </p>
                  <p className="mt-1 text-sm">{waitingText(s)}</p>
                </div>
                <StatusBadge status={s.status} raw />
              </Link>
            ))}
          </div>
        </section>
      ) : null}
    </div>
  );
}

function waitingText(s: Shipment): string {
  if (!s.clearing_agent_id) return "No clearing agent yet. Send this cargo to your agent so they can request a truck.";
  if (s.status === "TRUCK_REQUESTED") return "Your agent has requested a truck and is choosing a driver.";
  if (s.status === "READY_FOR_TRANSPORT") return "Cleared. Your agent will request a truck.";
  return "Your agent is handling clearance.";
}

function useLastPosition(tripId: string) {
  return useQuery({
    queryKey: ["trip-last-position", tripId],
    refetchInterval: 30_000,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("trip_locations")
        .select("recorded_at")
        .eq("trip_id", tripId)
        .order("recorded_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error) throw new Error(error.message);
      return data?.recorded_at ?? null;
    },
  });
}

function TrackedCargo({ shipment, trip }: { shipment: Shipment; trip: Trip }) {
  const { data: people } = useTripPeople(trip.id);
  const { data: incidents } = useTripIncidents(trip.id);
  const { data: lastSeen } = useLastPosition(trip.id);
  const { payment, view } = useTripPaymentView(trip);
  const problem = (incidents ?? []).find((i) => i.status !== "RESOLVED");
  const stale = lastSeen ? Date.now() - new Date(lastSeen).getTime() > STALE_AFTER_MS : false;
  const amount = formatGhs(Number(payment?.amount_ghs ?? trip.transport_fee_ghs ?? 0));

  return (
    <article className="panel p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="font-mono text-sm font-bold text-muted-foreground">{shipment.cargo_ref}</p>
          <h3 className="mt-0.5 text-lg font-extrabold">{shipment.description}</h3>
          <p className="mt-1 flex items-center gap-1.5 text-sm text-muted-foreground">
            <MapPin className="h-3.5 w-3.5 shrink-0" aria-hidden />
            {trip.pickup_location_text} → {trip.destination_text}
          </p>
        </div>
        <span
          className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium ${
            stale ? "border-status-pending/40 bg-status-pending-bg text-status-pending" : "border-border"
          }`}
        >
          <Navigation className="h-3.5 w-3.5" aria-hidden />
          {lastSeen ? `Truck last seen ${relativeTime(lastSeen)}` : "No position shared yet"}
        </span>
      </div>

      <TripProgress status={trip.status} className="mt-6" />

      {problem ? (
        <p className="mt-5 flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" aria-hidden />
          <span>
            <span className="font-semibold">Driver reported a problem:</span> {problem.description}
          </span>
        </p>
      ) : null}

      <dl className="mt-5 grid gap-4 border-t border-border pt-4 text-sm sm:grid-cols-3">
        <Fact icon={User} label="Driver" value={people?.driver_name ?? "—"} />
        <Fact icon={Truck} label="Truck" value={people?.truck_registration ?? "—"} mono />
        <Fact
          icon={view?.isPaid ? CheckCircle2 : CreditCard}
          label="Transport price"
          value={`${amount} · ${
            view?.isPaid ? view.statusText.toLowerCase() : view?.isMine ? "you pay" : view?.payer === "AGENT" ? "your agent pays" : "not paid yet"
          }`}
        />
      </dl>

      <div className="mt-5 flex flex-wrap gap-2">
        <Button asChild>
          <Link to={`/app/trips/${trip.id}`}>
            Track on the map
            <ArrowRight className="ml-2 h-4 w-4" />
          </Link>
        </Button>
        {view?.canPayMomo ? (
          <Button asChild variant="outline">
            <Link to={`/app/trips/${trip.id}?pay=1`}>
              <CreditCard className="mr-2 h-4 w-4" />
              Pay {amount}
            </Link>
          </Button>
        ) : null}
        {people?.driver_phone ? (
          <Button asChild variant="outline">
            <a href={`tel:${people.driver_phone}`}>
              <Phone className="mr-2 h-4 w-4" />
              Call driver
            </a>
          </Button>
        ) : null}
        {people?.agent_phone ? (
          <Button asChild variant="ghost">
            <a href={`tel:${people.agent_phone}`}>
              <Phone className="mr-2 h-4 w-4" />
              Call agent
            </a>
          </Button>
        ) : null}
      </div>
    </article>
  );
}

function Fact({ icon: Icon, label, value, mono = false }: { icon: typeof Truck; label: string; value: string; mono?: boolean }) {
  return (
    <div className="flex items-start gap-3">
      <Icon className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
      <div className="min-w-0">
        <dt className="text-xs text-muted-foreground">{label}</dt>
        <dd className={`font-semibold ${mono ? "font-mono tabular" : ""}`}>{value}</dd>
      </div>
    </div>
  );
}
