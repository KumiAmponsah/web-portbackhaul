import { useMemo, useState } from "react";
import { CheckCircle2, Clock, Loader2, Plus, Star, Truck, X } from "lucide-react";
import { Link, useNavigate } from "react-router-dom";
import { toast } from "sonner";

import { consigneeNeeds } from "@/components/app/Consignee";
import { PaymentTermsPanel } from "@/components/app/PaymentTerms";
import { ShareTrackingPanel } from "@/components/app/ShareTracking";
import { EmptyState } from "@/components/EmptyState";
import { PageHeader } from "@/components/PageHeader";
import { QueryErrorState } from "@/components/QueryErrorState";
import { Seo } from "@/components/Seo";
import { StatusBadge } from "@/components/StatusBadge";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  useAcceptQuote,
  useCancelTransportRequest,
  useCustomerRequests,
  useRejectQuote,
  useShipmentTerms,
  useTransportQuotes,
  type CustomerRequest,
  type TransportQuote,
} from "@/hooks/use-transport";
import { describeError } from "@/lib/errors";
import { formatDateTime, formatGhs } from "@/lib/format";
import { METHOD_LABEL } from "@/lib/payment";

const OPEN_STATUSES = ["REQUESTED", "OFFERED", "PENDING", "OPEN"];

/** Truck requests and the prices drivers sent for them. Clearing agents only. */
export default function TransportRequests() {
  const requests = useCustomerRequests();
  const quotes = useTransportQuotes();
  const [tab, setTab] = useState<"open" | "done">("open");

  const quotesByRequest = useMemo(() => {
    const map = new Map<string, TransportQuote[]>();
    for (const q of quotes.data ?? []) {
      const list = map.get(q.assignment_id) ?? [];
      list.push(q);
      map.set(q.assignment_id, list);
    }
    return map;
  }, [quotes.data]);

  const all = requests.data ?? [];
  const open = all.filter((r) => OPEN_STATUSES.includes(r.status));
  const done = all.filter((r) => !OPEN_STATUSES.includes(r.status));
  const shown = tab === "open" ? open : done;

  return (
    <div className="mx-auto w-full max-w-[1000px] animate-fade space-y-6">
      <Seo title="Truck requests · PortBackhaul" description="Your truck requests and driver prices." path="/app/agent/requests" noIndex />
      <PageHeader
        eyebrow="Transport"
        title="Truck requests and prices"
        subtitle="Drivers send their prices here. Accept one to book the driver and create the trip."
        actions={
          <Button asChild>
            <Link to="/app/agent/book">
              <Plus className="mr-2 h-4 w-4" />
              Request a truck
            </Link>
          </Button>
        }
      />

      <div className="flex gap-2">
        <Button variant={tab === "open" ? "default" : "outline"} size="sm" onClick={() => setTab("open")}>
          Waiting for a driver ({open.length})
        </Button>
        <Button variant={tab === "done" ? "default" : "outline"} size="sm" onClick={() => setTab("done")}>
          Accepted and past ({done.length})
        </Button>
      </div>

      {requests.isError ? (
        <QueryErrorState error={requests.error} onRetry={() => void requests.refetch()} subject="your requests" />
      ) : requests.isLoading ? (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" /> Loading your requests…
        </p>
      ) : shown.length === 0 ? (
        <div className="panel">
          <EmptyState
            icon={Truck}
            title={tab === "open" ? "No open requests" : "Nothing here yet"}
            description={tab === "open" ? "Request a truck and drivers will send their prices." : "Requests move here once you accept a price."}
          />
        </div>
      ) : (
        <div className="space-y-4">
          {shown.map((r) => (
            <RequestCard
              key={r.id}
              request={r}
              quotes={quotesByRequest.get(r.id) ?? []}
              quotesError={quotes.isError ? describeError(quotes.error) : null}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function RequestCard({
  request,
  quotes,
  quotesError,
}: {
  request: CustomerRequest;
  quotes: TransportQuote[];
  quotesError: string | null;
}) {
  const navigate = useNavigate();
  const accept = useAcceptQuote();
  const reject = useRejectQuote();
  const cancel = useCancelTransportRequest();
  const { data: terms } = useShipmentTerms(request.shipment_id);
  const [confirming, setConfirming] = useState<TransportQuote | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const isOpen = OPEN_STATUSES.includes(request.status);
  const youPay = terms?.payer === "AGENT";
  const isCash = terms?.payment_method === "CASH";
  /** Cash from an owner with no linked account: the app can't tell them, so the agent must. */
  const tellThem = terms ? consigneeNeeds(terms.payer, terms.payment_method, terms.owner_state).contact : false;
  const consignee = request.shipment?.consignee_name || "the consignee";
  const consigneePhone = request.shipment?.consignee_contact;
  /** Why a price can't be accepted yet, if anything is missing. */
  const blocker = !terms
    ? null
    : !terms.payer || !terms.payment_method
      ? "Choose who pays before you accept a price."
      : terms.payer === "OWNER" && !isCash && terms.owner_state !== "LINKED"
        ? "The cargo owner pays by mobile money but has no linked account yet. Share tracking with them, or change the payer."
        : null;
  const pending = quotes.filter((q) => q.status === "PENDING");

  async function doAccept(quote: TransportQuote) {
    setBusy(quote.quote_id);
    try {
      const tripId = await accept.mutateAsync(quote.quote_id);
      toast.success(
        youPay && !isCash
          ? "Price accepted. Pay now so the driver can start."
          : youPay
            ? "Price accepted. Pay the driver in cash. They confirm it in the app."
            : tellThem
              ? `Price accepted. Now tell ${consignee}${consigneePhone ? ` (${consigneePhone})` : ""} to pay the driver ${formatGhs(quote.amount_ghs)} in cash. PortBackhaul has not told them.`
              : "Price accepted. The cargo owner has been asked to pay.",
        tellThem ? { duration: 15_000 } : undefined,
      );
      navigate(`/app/trips/${tripId}${youPay && !isCash ? "?pay=1" : ""}`);
    } catch (error) {
      toast.error(describeError(error));
    } finally {
      setBusy(null);
      setConfirming(null);
    }
  }

  async function doReject(quote: TransportQuote) {
    setBusy(quote.quote_id);
    try {
      await reject.mutateAsync(quote.quote_id);
      toast.success("Price declined.");
    } catch (error) {
      toast.error(describeError(error));
    } finally {
      setBusy(null);
    }
  }

  async function doCancel() {
    if (!window.confirm("Cancel this truck request? Drivers who sent prices will be told.")) return;
    try {
      await cancel.mutateAsync(request.id);
      toast.success("Request cancelled.");
    } catch (error) {
      toast.error(describeError(error));
    }
  }

  return (
    <article className="panel p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-2">
            <Link
              to={`/app/shipments/${request.shipment_id}`}
              className="font-mono text-sm font-bold text-muted-foreground hover:text-foreground"
            >
              {request.shipment?.cargo_ref ?? "Cargo"}
            </Link>
            <StatusBadge status={request.status} raw />
          </p>
          <h2 className="mt-1 text-lg font-extrabold">
            {request.route_origin} → {request.route_destination}
          </h2>
          <p className="mt-0.5 text-sm text-muted-foreground">
            {request.shipment?.description ?? "Cargo"} · {request.truck_type.replace(/_/g, " ").toLowerCase()} ·{" "}
            {request.required_capacity_tons}T · pickup {formatDateTime(request.pickup_at)}
          </p>
        </div>
        {isOpen ? (
          <Button variant="outline" size="sm" onClick={() => void doCancel()} disabled={cancel.isPending}>
            <X className="mr-1.5 h-3.5 w-3.5" />
            Cancel request
          </Button>
        ) : request.trip ? (
          <Button asChild size="sm">
            <Link to={`/app/trips/${request.trip.id}`}>
              Open trip {request.trip.trip_ref}
            </Link>
          </Button>
        ) : null}
      </div>

      {isOpen ? (
        <div className="mt-5 grid gap-6 border-t border-border pt-4 md:grid-cols-2">
          <div>
            <h3 className="eyebrow mb-3">Payment</h3>
            <PaymentTermsPanel shipmentId={request.shipment_id} />
          </div>
          <div>
            <h3 className="eyebrow mb-3">Cargo owner tracking</h3>
            <ShareTrackingPanel shipmentId={request.shipment_id} cargoRef={request.shipment?.cargo_ref ?? "cargo"} />
          </div>
        </div>
      ) : null}

      {isOpen ? (
        <div className="mt-5 border-t border-border pt-4">
          <h3 className="eyebrow mb-3">Prices from drivers ({pending.length})</h3>
          {quotesError ? (
            <p className="text-sm text-destructive">{quotesError}</p>
          ) : pending.length === 0 ? (
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <Clock className="h-4 w-4" aria-hidden />
              Waiting for drivers to send prices. You'll get a notification for each one.
            </p>
          ) : (
            <ul className="space-y-3">
              {blocker ? (
                <li className="rounded-lg border border-status-pending/40 bg-status-pending-bg p-3 text-sm text-status-pending">{blocker}</li>
              ) : null}
              {pending.map((q, index) => (
                <li
                  key={q.quote_id}
                  className="flex flex-wrap items-center gap-4 rounded-lg border border-border p-4"
                >
                  <div className="min-w-0 flex-1">
                    <p className="flex flex-wrap items-center gap-2 font-semibold">
                      {q.driver_name ?? "Driver"}
                      {index === 0 && pending.length > 1 ? (
                        <span className="rounded bg-status-verified-bg px-1.5 py-0.5 text-[11px] font-bold uppercase text-status-verified">
                          Lowest
                        </span>
                      ) : null}
                    </p>
                    <p className="text-sm text-muted-foreground">
                      <span className="font-mono">{q.registration_no ?? "—"}</span> ·{" "}
                      {q.truck_type?.replace(/_/g, " ").toLowerCase()} {q.capacity_tons ? `· ${q.capacity_tons}T` : ""} ·{" "}
                      {q.completed_trips ?? 0} trips
                      {q.rating ? (
                        <>
                          {" "}
                          · <Star className="inline h-3 w-3" aria-hidden /> {Number(q.rating).toFixed(1)}
                        </>
                      ) : null}
                    </p>
                    {q.note ? <p className="mt-1 text-sm">“{q.note}”</p> : null}
                  </div>
                  <span className="font-mono text-2xl font-extrabold tabular text-primary">{formatGhs(q.amount_ghs)}</span>
                  <div className="flex gap-2">
                    <Button onClick={() => setConfirming(q)} disabled={busy !== null || !terms || blocker !== null}>
                      {busy === q.quote_id && accept.isPending ? (
                        <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                      ) : (
                        <CheckCircle2 className="mr-1.5 h-4 w-4" />
                      )}
                      Accept
                    </Button>
                    <Button variant="ghost" onClick={() => void doReject(q)} disabled={busy !== null}>
                      Decline
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}

      <AlertDialog open={confirming !== null} onOpenChange={(o) => !o && setConfirming(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Accept {confirming ? formatGhs(confirming.amount_ghs) : ""}?</AlertDialogTitle>
            <AlertDialogDescription>
              {confirming?.driver_name ?? "The driver"} ({confirming?.registration_no ?? "truck"}) will be booked for this job
              and the other prices are declined.{" "}
              {youPay ? "You pay" : `${terms?.owner_name ?? request.shipment?.consignee_name ?? "The cargo owner"} pays`}{" "}
              {confirming ? formatGhs(confirming.amount_ghs) : ""}
              {isCash
                ? " in cash to the driver, who confirms it in the app. PortBackhaul does not hold cash."
                : ` by ${METHOD_LABEL.MOMO.toLowerCase()}. PortBackhaul holds the money and releases it to the driver after delivery is confirmed.`}
              {tellThem ? ` You must tell ${consignee}${consigneePhone ? ` (${consigneePhone})` : ""} yourself: PortBackhaul does not contact them.` : ""}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Not yet</AlertDialogCancel>
            <AlertDialogAction onClick={() => confirming && void doAccept(confirming)}>{youPay && !isCash ? "Accept and continue to pay" : "Accept this price"}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </article>
  );
}
