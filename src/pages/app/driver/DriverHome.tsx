import { useMemo, useState } from "react";
import {
  CheckCircle2,
  Circle,
  CircleDollarSign,
  Loader2,
  MapPin,
  Navigation,
  Package,
  Power,
  Send,
  Truck,
  Undo2,
  X,
} from "lucide-react";
import { Link } from "react-router-dom";
import { toast } from "sonner";

import { CommissionWarning } from "@/components/app/CommissionOwed";
import { EmptyState } from "@/components/EmptyState";
import { QueryErrorState } from "@/components/QueryErrorState";
import { PageHeader } from "@/components/PageHeader";
import { Seo } from "@/components/Seo";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/hooks/use-auth";
import { useMyDriverRecord, useSetDriverAvailability } from "@/hooks/use-fleet";
import { usePaymentRecipient, usePayouts } from "@/hooks/use-payments";
import { useTrips } from "@/hooks/use-trips";
import {
  useDeclineJob,
  useDriverJobs,
  useMyTruck,
  useSubmitQuote,
  useWithdrawQuote,
  type DriverJob,
} from "@/hooks/use-transport";
import { PAYER_LABEL } from "@/lib/payment";
import { describeError } from "@/lib/errors";
import { formatDateTime, formatGhs, formatWeight } from "@/lib/format";

const ACTIVE_TRIP_STATUSES = [
  "DRIVER_ACCEPTED",
  "DRIVER_ARRIVED",
  "LOADING",
  "LOADED",
  "IN_TRANSIT",
  "ARRIVED_DESTINATION",
];

export default function DriverHome() {
  const { profile } = useAuth();
  const {
    data: driver,
    isLoading: loadingDriver,
    isError: driverFailed,
    error: driverError,
    refetch: refetchDriver,
  } = useMyDriverRecord();
  const { data: truck, isLoading: loadingTruck } = useMyTruck();
  const { data: trips } = useTrips();
  const { data: payouts } = usePayouts();
  const { data: recipient } = usePaymentRecipient();

  const accountApproved = profile?.account_status === "APPROVED";
  const driverVerified = driver?.verification_status === "VERIFIED";
  const truckApproved = truck?.verification_status === "VERIFIED";
  const ready = accountApproved && driverVerified && truckApproved;

  const jobs = useDriverJobs(ready);
  const setAvailability = useSetDriverAvailability();

  const activeTrip = useMemo(
    () => (trips ?? []).find((t) => ACTIVE_TRIP_STATUSES.includes(t.status)) ?? null,
    [trips],
  );

  const earnings = useMemo(() => {
    const rows = payouts ?? [];
    return {
      paid: rows.filter((p) => p.status === "PAID").reduce((sum, p) => sum + Number(p.amount_ghs), 0),
      pending: rows
        .filter((p) => p.status !== "PAID" && p.status !== "CANCELLED")
        .reduce((sum, p) => sum + Number(p.amount_ghs), 0),
    };
  }, [payouts]);

  async function handleAvailability(next: boolean) {
    try {
      await setAvailability.mutateAsync(next);
      toast.success(next ? "You're available for cargo" : "You're now off duty");
    } catch (error) {
      toast.error(describeError(error));
    }
  }

  if (driverFailed) {
    return (
      <div className="p-8">
        <QueryErrorState error={driverError} onRetry={() => void refetchDriver()} subject="your driver profile" />
      </div>
    );
  }

  if (loadingDriver || loadingTruck) {
    return (
      <div className="flex items-center gap-2 p-8 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" /> Loading your driver profile…
      </div>
    );
  }

  const checklist = [
    { done: accountApproved, label: "Account approved", hint: "An administrator reviews your documents.", to: "/app/profile" },
    { done: driverVerified, label: "Driver licence verified", hint: "Upload your licence under Profile & documents.", to: "/app/profile" },
    { done: Boolean(truck), label: "Truck added", hint: "Add your truck's registration, type and capacity.", to: "/app/driver/truck" },
    { done: truckApproved, label: "Truck approved", hint: truck?.verification_status === "REJECTED" ? "Your truck was not approved. Check the details and save again." : "An administrator checks your truck details.", to: "/app/driver/truck" },
    { done: Boolean(recipient), label: "Mobile money payout set up", hint: "Nobody can pay you by mobile money until this is set.", to: "/app/driver/mobile-money" },
  ];
  const outstanding = checklist.filter((c) => !c.done);

  return (
    <div className="mx-auto w-full max-w-[900px] animate-fade space-y-6">
      <Seo title="Driver · PortBackhaul" description="Your jobs, trips and earnings." path="/app/driver" noIndex />

      <PageHeader
        eyebrow="Driver"
        title={profile?.full_name ?? "Driver"}
        subtitle={
          truck
            ? `Truck ${truck.registration_no} · ${truck.truck_type.replace(/_/g, " ")} · ${truck.capacity_tons}T`
            : "No truck added yet"
        }
      />

      <CommissionWarning linkToEarnings />

      {outstanding.length > 0 ? (
        <section className="panel p-6">
          <h2 className="text-lg font-extrabold">Before you can take jobs</h2>
          <ul className="mt-4 space-y-3">
            {checklist.map((item) => (
              <li key={item.label} className="flex items-start gap-3">
                {item.done ? (
                  <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-status-verified" aria-hidden />
                ) : (
                  <Circle className="mt-0.5 h-5 w-5 shrink-0 text-muted-foreground" aria-hidden />
                )}
                <div className="min-w-0 flex-1">
                  <p className={`font-semibold ${item.done ? "text-muted-foreground line-through" : ""}`}>{item.label}</p>
                  {!item.done ? <p className="text-sm text-muted-foreground">{item.hint}</p> : null}
                </div>
                {!item.done ? (
                  <Button asChild size="sm" variant="outline">
                    <Link to={item.to}>Open</Link>
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {/* Availability: the main driver control, made large on purpose */}
      <section className="panel flex items-center justify-between gap-4 p-6">
        <div className="flex items-center gap-4">
          <span
            className={`flex h-14 w-14 items-center justify-center rounded-lg ${
              driver?.is_available ? "bg-status-verified-bg text-status-verified" : "bg-muted text-muted-foreground"
            }`}
          >
            <Power className="h-7 w-7" aria-hidden />
          </span>
          <div>
            <h2 className="text-xl font-extrabold">Available for cargo</h2>
            <p className="mt-0.5 text-sm text-muted-foreground">
              {!driver
                ? "Add your truck first to switch this on."
                : driver.is_available
                  ? "Matching jobs will show below so you can send your price."
                  : "You will not see new open jobs."}
            </p>
          </div>
        </div>
        <Switch
          checked={driver?.is_available ?? false}
          disabled={!driver || setAvailability.isPending}
          onCheckedChange={(checked) => void handleAvailability(checked)}
          aria-label="Available for cargo"
          className="scale-125"
        />
      </section>

      {/* Current job */}
      <section>
        <h2 className="eyebrow mb-3">Current job</h2>
        {activeTrip ? (
          <Link
            to={`/app/driver/trip/${activeTrip.id}`}
            className="panel block p-6 transition-all hover:border-primary/40 hover:shadow-[0_2px_8px_rgba(27,38,59,0.08)]"
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <span className="font-mono text-lg font-bold tabular">{activeTrip.trip_ref}</span>
                <p className="mt-1.5 flex items-center gap-1.5 text-base font-semibold">
                  <MapPin className="h-4 w-4 text-muted-foreground" aria-hidden />
                  {activeTrip.pickup_location_text} → {activeTrip.destination_text}
                </p>
              </div>
              <StatusBadge status={activeTrip.status} raw />
            </div>
            <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
              <span className="font-mono text-xl font-extrabold tabular text-primary">
                {formatGhs(activeTrip.transport_fee_ghs)}
              </span>
              <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-primary">
                <Navigation className="h-4 w-4" aria-hidden />
                Open trip
              </span>
            </div>
          </Link>
        ) : (
          <div className="panel">
            <EmptyState
              icon={Truck}
              title="No active trip"
              description="Send your price on a job below. When the clearing agent accepts it, your trip starts here."
            />
          </div>
        )}
      </section>

      {/* Jobs: direct requests and open requests that match this driver's truck */}
      <section>
        <h2 className="eyebrow mb-3">Jobs you can price ({jobs.data?.length ?? 0})</h2>
        {!ready ? (
          <div className="panel">
            <EmptyState
              icon={Package}
              title="Jobs appear once you're approved"
              description="Finish the steps above. Then matching jobs will show here."
            />
          </div>
        ) : jobs.isError ? (
          <QueryErrorState error={jobs.error} onRetry={() => void jobs.refetch()} subject="jobs" />
        ) : jobs.isLoading ? (
          <div className="flex items-center gap-2 p-4 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> Looking for jobs…
          </div>
        ) : (jobs.data ?? []).length === 0 ? (
          <div className="panel">
            <EmptyState
              icon={Package}
              title={activeTrip ? "Finish your current trip first" : "No jobs right now"}
              description={
                activeTrip
                  ? "New jobs show again after your current trip is delivered."
                  : driver?.is_available
                    ? `Stay available. New ${truck?.truck_type.replace(/_/g, " ").toLowerCase() ?? ""} jobs will show here and as notifications.`
                    : "Switch on “Available for cargo” to see open jobs."
              }
            />
          </div>
        ) : (
          <div className="space-y-4">
            {(jobs.data ?? []).map((job) => (
              <JobCard key={job.assignment_id} job={job} />
            ))}
          </div>
        )}
      </section>

      {/* Earnings */}
      <section className="grid gap-4 sm:grid-cols-2">
        <div className="panel p-5">
          <p className="flex items-center gap-2 text-sm font-medium text-muted-foreground">
            <CircleDollarSign className="h-4 w-4" aria-hidden />
            Paid out
          </p>
          <p className="mt-1 font-mono text-2xl font-extrabold tabular text-status-verified">
            {formatGhs(earnings.paid)}
          </p>
        </div>
        <div className="panel p-5">
          <p className="text-sm font-medium text-muted-foreground">Awaiting release</p>
          <p className="mt-1 font-mono text-2xl font-extrabold tabular text-status-pending">
            {formatGhs(earnings.pending)}
          </p>
        </div>
      </section>

      <div className="flex flex-wrap gap-2">
        <Button asChild variant="outline">
          <Link to="/app/driver/truck">My truck</Link>
        </Button>
        <Button asChild variant="outline">
          <Link to="/app/driver/trips">Completed trips</Link>
        </Button>
        <Button asChild variant="outline">
          <Link to="/app/driver/earnings">Earnings & payout</Link>
        </Button>
        <Button asChild variant="outline">
          <Link to="/app/profile">Profile & documents</Link>
        </Button>
      </div>
    </div>
  );
}

/** One job. The driver types their own price; the clearing agent then picks a driver. */
function JobCard({ job }: { job: DriverJob }) {
  const submit = useSubmitQuote();
  const withdraw = useWithdrawQuote();
  const decline = useDeclineJob();
  const quoted = job.quote_status === "PENDING";
  const [editing, setEditing] = useState(!quoted);
  const [amount, setAmount] = useState(job.quote_amount_ghs ? String(job.quote_amount_ghs) : "");
  const [note, setNote] = useState(job.quote_note ?? "");
  const busy = submit.isPending || withdraw.isPending || decline.isPending;

  async function sendPrice() {
    const value = Number(amount);
    if (!Number.isFinite(value) || value <= 0) {
      toast.error("Enter your price in Ghana cedis.");
      return;
    }
    try {
      await submit.mutateAsync({ assignmentId: job.assignment_id, amount: value, note: note.trim() || undefined });
      toast.success(quoted ? "Price updated." : "Price sent. You'll be notified if the clearing agent accepts.");
      setEditing(false);
    } catch (error) {
      toast.error(describeError(error));
    }
  }

  async function withdrawPrice() {
    if (!job.quote_id) return;
    try {
      await withdraw.mutateAsync(job.quote_id);
      toast.success("Price withdrawn.");
      setEditing(true);
    } catch (error) {
      toast.error(describeError(error));
    }
  }

  async function declineJob() {
    try {
      await decline.mutateAsync({ assignmentId: job.assignment_id, reason: "Declined by driver" });
      toast.success("Job hidden.");
    } catch (error) {
      toast.error(describeError(error));
    }
  }

  const truckType = job.truck_type.replace(/_/g, " ");

  return (
    <article className="panel animate-rise p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <span className="font-mono text-sm font-bold tabular text-muted-foreground">
            {job.cargo_ref ?? "New job"}
            {job.is_direct ? " · Sent to you" : ""}
          </span>
          <h3 className="mt-1 text-xl font-extrabold">
            {job.route_origin} → {job.route_destination}
          </h3>
        </div>
        {quoted ? (
          <div className="text-right">
            <p className="eyebrow">Your price</p>
            <span className="font-mono text-2xl font-extrabold tabular text-primary">
              {formatGhs(job.quote_amount_ghs)}
            </span>
          </div>
        ) : null}
      </div>

      <dl className="mt-5 grid grid-cols-2 gap-4 border-t border-border pt-4 text-sm sm:grid-cols-4">
        <Field label="Cargo" value={job.cargo_description ?? job.cargo_type ?? truckType} />
        <Field label="Weight" value={formatWeight(job.weight_kg)} />
        <Field label="Truck needed" value={`${truckType} · ${job.required_capacity_tons}T`} />
        <Field label="Pickup" value={formatDateTime(job.pickup_at)} />
      </dl>

      {job.payer && job.payment_method ? (
        <p className="mt-3 text-sm">
          <span className="font-semibold">Payment:</span> {PAYER_LABEL[job.payer].toLowerCase()} pays{" "}
          {job.payment_method === "CASH" ? "you in cash" : "by mobile money"}
        </p>
      ) : null}
      {job.notes ? <p className="mt-3 rounded-md bg-muted/60 p-3 text-sm text-muted-foreground">{job.notes}</p> : null}

      {editing ? (
        <div className="mt-5 space-y-3 rounded-lg border border-border p-4">
          <div className="grid gap-3 sm:grid-cols-[200px_1fr]">
            <div>
              <Label htmlFor={`price-${job.assignment_id}`}>Your transport price (GH₵)</Label>
              <Input
                id={`price-${job.assignment_id}`}
                inputMode="decimal"
                type="number"
                min={1}
                step="0.01"
                className="mt-1 h-12 font-mono text-lg"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                placeholder="e.g. 3500"
              />
            </div>
            <div>
              <Label htmlFor={`note-${job.assignment_id}`}>Note for the clearing agent (optional)</Label>
              <Textarea
                id={`note-${job.assignment_id}`}
                className="mt-1 min-h-12"
                rows={2}
                maxLength={300}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="e.g. Can load tomorrow at 6am"
              />
            </div>
          </div>
          <div className="flex flex-wrap gap-3">
            <Button size="lg" className="h-12 flex-1 text-base" onClick={() => void sendPrice()} disabled={busy}>
              {submit.isPending ? <Loader2 className="mr-2 h-5 w-5 animate-spin" /> : <Send className="mr-2 h-5 w-5" />}
              {quoted ? "Update price" : "Send price"}
            </Button>
            {quoted ? (
              <Button size="lg" variant="ghost" className="h-12" onClick={() => setEditing(false)} disabled={busy}>
                Cancel
              </Button>
            ) : (
              <Button size="lg" variant="outline" className="h-12" onClick={() => void declineJob()} disabled={busy}>
                <X className="mr-2 h-5 w-5" />
                Not interested
              </Button>
            )}
          </div>
        </div>
      ) : (
        <div className="mt-5 flex flex-wrap items-center gap-3">
          <p className="flex-1 text-sm text-muted-foreground">
            Waiting for the clearing agent to choose. You'll get a notification if they accept your price.
          </p>
          <Button variant="outline" onClick={() => setEditing(true)} disabled={busy}>
            Change price
          </Button>
          <Button variant="ghost" onClick={() => void withdrawPrice()} disabled={busy}>
            <Undo2 className="mr-2 h-4 w-4" />
            Withdraw
          </Button>
        </div>
      )}
    </article>
  );
}

function Field({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="eyebrow mb-0.5">{label}</dt>
      <dd className="truncate font-medium">{value}</dd>
    </div>
  );
}
