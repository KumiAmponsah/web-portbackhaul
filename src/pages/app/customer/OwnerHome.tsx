import { useMemo } from "react";
import { ArrowRight, CheckCircle2, MapPin, Package, Plus, Tag, Truck } from "lucide-react";
import { Link } from "react-router-dom";

import { EmptyState } from "@/components/EmptyState";
import { PageHeader } from "@/components/PageHeader";
import { Seo } from "@/components/Seo";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hooks/use-auth";
import { useShipments } from "@/hooks/use-shipments";
import { useTransportQuotes } from "@/hooks/use-transport";
import { useTrips } from "@/hooks/use-trips";
import { formatDate, formatGhs } from "@/lib/format";

const ACTIVE = ["DRIVER_ACCEPTED", "DRIVER_ARRIVED", "LOADING", "LOADED", "IN_TRANSIT", "ARRIVED_DESTINATION"];

/** Cargo owner / consignee home: book trucks, compare prices, follow trips. */
export default function OwnerHome() {
  const { profile } = useAuth();
  const { data: shipments } = useShipments();
  const { data: trips } = useTrips();
  const { data: quotes } = useTransportQuotes();

  const activeTrips = useMemo(() => (trips ?? []).filter((t) => ACTIVE.includes(t.status)), [trips]);
  const delivered = useMemo(
    () => (trips ?? []).filter((t) => ["DELIVERY_CONFIRMED", "COMPLETED"].includes(t.status)).length,
    [trips],
  );
  const waitingPrices = (quotes ?? []).filter((q) => q.status === "PENDING").length;
  const recentCargo = (shipments ?? []).slice(0, 6);

  return (
    <div className="mx-auto w-full max-w-[1100px] animate-fade space-y-6">
      <Seo title="Cargo owner · PortBackhaul" description="Book trucks and follow your cargo." path="/app/owner" noIndex />
      <PageHeader
        eyebrow="Cargo owner"
        title={profile?.company_name || profile?.full_name || "Your cargo"}
        subtitle="Book a verified truck, compare drivers' prices and follow your goods to the door."
        actions={
          <Button asChild size="lg">
            <Link to="/app/owner/book">
              <Plus className="mr-2 h-4 w-4" />
              Book a truck
            </Link>
          </Button>
        }
      />

      <section className="grid gap-4 sm:grid-cols-3">
        <StatCard icon={Tag} label="Prices waiting for you" value={waitingPrices} to="/app/owner/requests" highlight={waitingPrices > 0} />
        <StatCard icon={Truck} label="Trips on the road" value={activeTrips.length} to="/app/owner/trips" />
        <StatCard icon={CheckCircle2} label="Delivered" value={delivered} to="/app/owner/completed" />
      </section>

      <section>
        <h2 className="eyebrow mb-3">Trips on the road</h2>
        {activeTrips.length === 0 ? (
          <div className="panel">
            <EmptyState icon={Truck} title="No active trips" description="When you accept a driver's price, the trip shows here." />
          </div>
        ) : (
          <div className="space-y-3">
            {activeTrips.map((trip) => (
              <Link
                key={trip.id}
                to={`/app/trips/${trip.id}`}
                className="panel flex flex-wrap items-center justify-between gap-3 p-5 transition-all hover:border-primary/40"
              >
                <div className="min-w-0">
                  <p className="flex items-center gap-2">
                    <span className="font-mono font-bold">{trip.trip_ref}</span>
                    <StatusBadge status={trip.status} raw />
                  </p>
                  <p className="mt-1 flex items-center gap-1.5 text-sm text-muted-foreground">
                    <MapPin className="h-3.5 w-3.5" aria-hidden />
                    {trip.pickup_location_text} → {trip.destination_text}
                  </p>
                </div>
                <span className="flex items-center gap-3">
                  <span className="font-mono font-bold">{formatGhs(trip.transport_fee_ghs)}</span>
                  <ArrowRight className="h-4 w-4 text-muted-foreground" aria-hidden />
                </span>
              </Link>
            ))}
          </div>
        )}
      </section>

      <section>
        <div className="mb-3 flex items-center justify-between">
          <h2 className="eyebrow">Your cargo</h2>
          <Link to="/app/owner/requests" className="text-sm font-medium text-primary hover:underline">
            Truck requests →
          </Link>
        </div>
        {recentCargo.length === 0 ? (
          <div className="panel">
            <EmptyState
              icon={Package}
              title="No cargo yet"
              description="Book a truck to add your first cargo. You can also send it to your clearing agent."
            />
          </div>
        ) : (
          <div className="panel divide-y divide-border">
            {recentCargo.map((s) => (
              <Link key={s.id} to={`/app/shipments/${s.id}`} className="flex flex-wrap items-center justify-between gap-3 px-5 py-4 hover:bg-muted/40">
                <div className="min-w-0">
                  <p className="font-mono text-sm font-bold">{s.cargo_ref}</p>
                  <p className="truncate text-sm text-muted-foreground">
                    {s.description} · {s.pickup_location_text ?? "—"} → {s.destination_city ?? "—"}
                  </p>
                </div>
                <span className="flex items-center gap-3">
                  <span className="text-xs text-muted-foreground">{formatDate(s.created_at)}</span>
                  <StatusBadge status={s.status} raw />
                </span>
              </Link>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

function StatCard({
  icon: Icon,
  label,
  value,
  to,
  highlight = false,
}: {
  icon: typeof Truck;
  label: string;
  value: number;
  to: string;
  highlight?: boolean;
}) {
  return (
    <Link
      to={to}
      className={`panel flex items-center gap-4 p-5 transition-all hover:border-primary/40 ${highlight ? "border-primary ring-1 ring-primary" : ""}`}
    >
      <span className="flex h-11 w-11 items-center justify-center rounded-lg bg-primary/10 text-primary">
        <Icon className="h-5 w-5" aria-hidden />
      </span>
      <span>
        <span className="block font-mono text-2xl font-extrabold tabular">{value}</span>
        <span className="text-sm text-muted-foreground">{label}</span>
      </span>
    </Link>
  );
}
