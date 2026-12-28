import { CircleDollarSign, Loader2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";

import { CommissionOwed } from "@/components/app/CommissionOwed";
import { PayoutDetailsCard } from "@/components/app/PayoutDetailsCard";
import { EmptyState } from "@/components/EmptyState";
import { QueryErrorState } from "@/components/QueryErrorState";
import { PageHeader } from "@/components/PageHeader";
import { Seo } from "@/components/Seo";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { usePayouts } from "@/hooks/use-payments";
import { useMyTransfers, usePayDriver } from "@/hooks/use-trip-money";
import { useTrips } from "@/hooks/use-trips";
import { describeError } from "@/lib/errors";
import { formatDate, formatGhs } from "@/lib/format";

export default function DriverEarnings() {
  const { data: payouts, isLoading, isError, error, refetch } = usePayouts();
  const { data: trips } = useTrips();
  const { data: transfers } = useMyTransfers();
  const payDriver = usePayDriver();
  const [busyId, setBusyId] = useState<string | null>(null);

  const tripRef = useMemo(() => {
    const map = new Map<string, string>();
    for (const trip of trips ?? []) map.set(trip.id, trip.trip_ref);
    return map;
  }, [trips]);

  const totals = useMemo(() => {
    const rows = payouts ?? [];
    return {
      paid: rows.filter((p) => p.status === "PAID").reduce((sum, p) => sum + Number(p.amount_ghs), 0),
      pending: rows
        .filter((p) => !["PAID", "CANCELLED", "FAILED"].includes(p.status))
        .reduce((sum, p) => sum + Number(p.amount_ghs), 0),
    };
  }, [payouts]);

  // Opening this page picks up any payment that is waiting or still being sent.
  const checked = useRef(new Set<string>());
  const { mutate: sendOrCheck } = payDriver;
  useEffect(() => {
    for (const { trip_id, status } of payouts ?? []) {
      if (!trip_id || checked.current.has(trip_id) || !["PENDING", "REQUESTED", "APPROVED", "PROCESSING"].includes(status)) continue;
      checked.current.add(trip_id);
      sendOrCheck(trip_id);
    }
  }, [payouts, sendOrCheck]);

  const deducted = (tripId: string | null) =>
    Number((transfers ?? []).find((t) => t.trip_id === tripId && t.status !== "FAILED")?.deducted_ghs ?? 0);

  async function handleGetPaid(tripId: string) {
    setBusyId(tripId);
    try {
      const status = await payDriver.mutateAsync(tripId);
      if (status === "SUCCESS") toast.success("The money has been sent to your mobile money.");
      else if (status === "FAILED") toast.error("The payment didn't go through. PortBackhaul has been told and will sort it out.");
      else toast.success("Your money is on its way.");
    } catch (error) {
      toast.error(describeError(error));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="mx-auto w-full max-w-[900px] animate-fade space-y-6">
      <Seo title="Earnings · PortBackhaul" description="Your trip earnings and payouts." path="/app/driver/earnings" noIndex />

      <PageHeader eyebrow="Driver" title="Earnings" subtitle="Your share after the platform commission." />

      <CommissionOwed />

      <PayoutDetailsCard />

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="panel p-5">
          <p className="text-sm font-medium text-muted-foreground">Paid out</p>
          <p className="mt-1 font-mono text-3xl font-extrabold tabular text-status-verified">{formatGhs(totals.paid)}</p>
        </div>
        <div className="panel p-5">
          <p className="text-sm font-medium text-muted-foreground">Awaiting payout</p>
          <p className="mt-1 font-mono text-3xl font-extrabold tabular text-status-pending">{formatGhs(totals.pending)}</p>
        </div>
      </div>

      {isError ? (
        <div className="panel">
          <QueryErrorState error={error} onRetry={() => void refetch()} subject="earnings" compact />
        </div>
      ) : isLoading ? (
        <div className="panel p-6 text-sm text-muted-foreground">Loading…</div>
      ) : (payouts ?? []).length === 0 ? (
        <div className="panel">
          <EmptyState
            icon={CircleDollarSign}
            title="No earnings yet"
            description="Your earnings appear after a delivery is confirmed on one of your trips."
          />
        </div>
      ) : (
        <div className="panel divide-y divide-border">
          {(payouts ?? []).map((payout) => (
            <div key={payout.id} className="flex flex-wrap items-center justify-between gap-4 px-5 py-4">
              <div>
                <p className="font-mono text-sm font-bold tabular">
                  {payout.trip_id ? (tripRef.get(payout.trip_id) ?? "—") : "—"}
                </p>
                <p className="mt-0.5 text-sm text-muted-foreground">{formatDate(payout.created_at)}</p>
                {deducted(payout.trip_id) > 0 ? (
                  <p className="text-sm text-muted-foreground">{formatGhs(deducted(payout.trip_id))} commission from cash jobs taken off</p>
                ) : null}
              </div>
              <div className="flex items-center gap-4">
                <span className="font-mono text-lg font-bold tabular">{formatGhs(payout.amount_ghs)}</span>
                <StatusBadge status={payout.status} raw />
                {payout.trip_id && ["PENDING", "REQUESTED", "APPROVED", "PROCESSING"].includes(payout.status) ? (
                  <Button size="sm" variant="outline" onClick={() => void handleGetPaid(payout.trip_id!)} disabled={busyId !== null}>
                    {busyId === payout.trip_id ? <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" /> : null}
                    {payout.status === "PROCESSING" ? "Check payment" : "Get my money"}
                  </Button>
                ) : null}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
