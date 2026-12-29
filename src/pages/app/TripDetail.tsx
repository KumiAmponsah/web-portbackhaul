import { AlertTriangle, ArrowLeft, CheckCircle2, CreditCard, KeyRound, Loader2, PackageCheck, Phone, ShieldAlert } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { PaymentTermsPanel } from "@/components/app/PaymentTerms";
import { ShareTrackingPanel } from "@/components/app/ShareTracking";
import { IncidentList } from "@/components/app/TripIncidents";
import { AdminCancelTrip, CancelTripButton, CancellationPanel } from "@/components/app/TripCancellation";
import { TripProgress } from "@/components/app/TripProgress";
import { MomoPaymentDialog, type MomoPaymentTarget } from "@/components/MomoPaymentDialog";
import { PageHeader } from "@/components/PageHeader";
import { QueryErrorState } from "@/components/QueryErrorState";
import { RouteMap } from "@/components/RouteMap";
import { Seo } from "@/components/Seo";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hooks/use-auth";
import { useShipment } from "@/hooks/use-shipments";
import { useTripPaymentView } from "@/hooks/use-trip-payment";
import { useConfirmLoading, useIssueDeliveryCode, useTripIncidents, useTripPeople } from "@/hooks/use-transport";
import { useTrip, useTripHistory, useTripLocations } from "@/hooks/use-trips";
import { useRoute } from "@/hooks/use-route";
import { describeError } from "@/lib/errors";
import { formatDateTime, formatGhs, formatTime } from "@/lib/format";
import { METHOD_LABEL, PAYER_LABEL } from "@/lib/payment";
import { CUSTOMER_ROLES, roleHome, type Role } from "@/lib/roles";
import { statusLabel } from "@/lib/status";

export default function TripDetail() {
  const { id } = useParams<{ id: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const { profile } = useAuth();
  const queryClient = useQueryClient();

  const { data: trip, isLoading, isError, error, refetch } = useTrip(id);
  const { data: shipment } = useShipment(trip?.shipment_id);
  const { data: history } = useTripHistory(id);
  const { data: locations } = useTripLocations(id);
  const { data: people } = useTripPeople(id);
  const { data: incidents } = useTripIncidents(id);
  const { payment: tripPayment, view: payView } = useTripPaymentView(trip);

  const { data: route } = useRoute(
    trip?.pickup_lat && trip?.pickup_lng ? { lat: trip.pickup_lat, lng: trip.pickup_lng } : null,
    trip?.destination_lat && trip?.destination_lng ? { lat: trip.destination_lat, lng: trip.destination_lng } : null,
  );

  const issueCode = useIssueDeliveryCode();
  const confirmLoading = useConfirmLoading();
  const [code, setCode] = useState<string | null>(null);
  const [paymentTarget, setPaymentTarget] = useState<MomoPaymentTarget | null>(null);
  const [paymentOpen, setPaymentOpen] = useState(false);
  const autoOpened = useRef(false);

  const trail = useMemo(() => (locations ?? []).map((l) => ({ lat: l.latitude, lng: l.longitude })), [locations]);
  const lastPing = locations?.[locations.length - 1] ?? null;

  const isCustomer = CUSTOMER_ROLES.includes(profile?.role as Role);
  const isAdmin = profile?.role === "ADMIN";
  const isAgent = profile?.role === "CLEARING_AGENT" && trip?.clearing_agent_id === profile.id;
  // The agent hands the goods over at the port. Old trips without an agent fall to the owner.
  const confirmsLoading = isAgent || (isCustomer && Boolean(trip) && !trip!.clearing_agent_id);
  const canPay = Boolean(payView?.canPayMomo);
  const paymentSettled = Boolean(payView?.isPaid);

  function openPay() {
    if (!tripPayment || !trip) {
      toast.error("The payment for this trip is not ready yet. Refresh the page in a moment.");
      return;
    }
    setPaymentTarget({
      paymentId: tripPayment.id,
      amountGhs: Number(tripPayment.amount_ghs),
      label: `Trip ${trip.trip_ref} · ${trip.pickup_location_text ?? ""} → ${trip.destination_text ?? ""}`,
    });
    setPaymentOpen(true);
  }

  // Arriving from "Accept price": open the payment straight away.
  useEffect(() => {
    if (autoOpened.current || searchParams.get("pay") !== "1" || !canPay) return;
    autoOpened.current = true;
    openPay();
    searchParams.delete("pay");
    setSearchParams(searchParams, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canPay, searchParams]);

  if (isError) {
    return (
      <div className="p-8">
        <QueryErrorState error={error} onRetry={() => void refetch()} subject="this trip" />
      </div>
    );
  }
  if (isLoading) {
    return (
      <div className="flex items-center gap-2 p-8 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" /> Loading trip…
      </div>
    );
  }
  if (!trip) {
    return (
      <div className="panel mx-auto max-w-lg p-8 text-center">
        <ShieldAlert className="mx-auto h-8 w-8 text-muted-foreground" aria-hidden />
        <h1 className="mt-3 text-lg font-bold">Trip not available</h1>
        <p className="mt-2 text-sm text-muted-foreground">You are not authorised to view this trip.</p>
        <Button asChild className="mt-5" variant="outline">
          <Link to="/app">Back to dashboard</Link>
        </Button>
      </div>
    );
  }

  async function handleIssueCode() {
    try {
      const value = await issueCode.mutateAsync(trip!.id);
      setCode(value);
      toast.success("Delivery code ready. Give it to the person receiving the cargo.");
    } catch (err) {
      toast.error(describeError(err));
    }
  }

  async function handleLoading(complete: boolean) {
    try {
      await confirmLoading.mutateAsync({ tripId: trip!.id, complete });
      toast.success(complete ? "Loading complete. The driver can start the trip." : "Loading started.");
    } catch (err) {
      toast.error(describeError(err));
    }
  }

  const openIncidents = (incidents ?? []).filter((i) => i.status !== "RESOLVED");
  const truckStopped = openIncidents.some((i) => !i.can_continue);

  const step: { text: string; action?: React.ReactNode } | null = !isCustomer
    ? null
    : trip.status === "DRIVER_ACCEPTED"
      ? { text: "The driver is on the way to the pickup point. You'll be notified when they arrive." }
      : trip.status === "DRIVER_ARRIVED"
        ? !confirmsLoading
          ? { text: "The truck is at the pickup point. Your clearing agent confirms when it is loaded." }
          : {
            text: "The driver is at the pickup point. Point your phone's camera at the QR code on the driver's screen to check it is the right truck. Then confirm when loading starts or is finished.",
            action: (
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" onClick={() => void handleLoading(false)} disabled={confirmLoading.isPending}>
                  Loading has started
                </Button>
                <Button onClick={() => void handleLoading(true)} disabled={confirmLoading.isPending}>
                  <PackageCheck className="mr-2 h-4 w-4" />
                  Truck is fully loaded
                </Button>
              </div>
            ),
          }
        : trip.status === "LOADING"
          ? !confirmsLoading
            ? { text: "Your goods are being loaded. Your clearing agent confirms when the truck is full." }
            : {
              text: "Loading is in progress. Confirm when the truck is fully loaded so the driver can leave.",
              action: (
                <Button onClick={() => void handleLoading(true)} disabled={confirmLoading.isPending}>
                  <PackageCheck className="mr-2 h-4 w-4" />
                  Truck is fully loaded
                </Button>
              ),
            }
          : trip.status === "LOADED"
            ? { text: "Loaded. Waiting for the driver to start the trip." }
            : trip.status === "IN_TRANSIT"
              ? { text: "Your cargo is on the road. Follow the truck on the map below." }
              : trip.status === "ARRIVED_DESTINATION"
                ? {
                    text: "The truck has arrived. Get a delivery code and give it to the person receiving the cargo. The driver types it in to confirm delivery.",
                    action: (
                      <Button onClick={() => void handleIssueCode()} disabled={issueCode.isPending}>
                        {issueCode.isPending ? (
                          <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                        ) : (
                          <KeyRound className="mr-2 h-4 w-4" />
                        )}
                        {code ? "Get a new code" : "Get delivery code"}
                      </Button>
                    ),
                  }
                : null;

  return (
    <div className="mx-auto w-full max-w-[1200px] animate-fade space-y-6">
      <Seo title={`${trip.trip_ref} · PortBackhaul`} description="Trip record." path={`/app/trips/${trip.id}`} noIndex />

      <Link
        to={isAdmin ? "/admin/trips" : roleHome(profile?.role)}
        className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="h-3.5 w-3.5" aria-hidden />
        Back
      </Link>

      <PageHeader
        title={
          <span className="flex flex-wrap items-center gap-3">
            <span className="font-mono tabular">{trip.trip_ref}</span>
            <StatusBadge status={trip.status} raw className="text-xs" />
          </span>
        }
        subtitle={`${trip.pickup_location_text} → ${trip.destination_text}`}
        meta={<span className="font-mono text-lg font-extrabold tabular">{formatGhs(trip.transport_fee_ghs)}</span>}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {canPay ? (
              <Button size="lg" onClick={openPay}>
                <CreditCard className="mr-2 h-4 w-4" />
                Pay now {tripPayment ? formatGhs(Number(tripPayment.amount_ghs)) : ""}
              </Button>
            ) : null}
            {paymentSettled ? (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-status-verified/40 bg-status-verified-bg px-3 py-1.5 text-xs font-semibold text-status-verified">
                <CheckCircle2 className="h-3.5 w-3.5" aria-hidden />
                {payView!.statusText}
              </span>
            ) : null}
          </div>
        }
      />

      {trip.status === "CANCELLED" ? (
        <CancellationPanel tripId={trip.id} status={trip.status} agentId={trip.clearing_agent_id} />
      ) : (
        <section className="panel p-6">
          <TripProgress status={trip.status} />
        </section>
      )}

      {canPay ? (
        <div className="panel flex flex-wrap items-center justify-between gap-3 border-primary/40 bg-primary/5 p-5">
          <p className="text-sm">
            <span className="font-semibold">Payment needed.</span> Pay {tripPayment ? formatGhs(Number(tripPayment.amount_ghs)) : ""} by
            mobile money to secure the truck. PortBackhaul holds it and releases it to the driver after delivery.
          </p>
          <Button onClick={openPay}>
            <CreditCard className="mr-2 h-4 w-4" />
            Pay now
          </Button>
        </div>
      ) : null}

      {payView && !payView.isPaid && payView.isMine && payView.isCash && trip.status !== "CANCELLED" ? (
        <div className="panel border-primary/40 bg-primary/5 p-5 text-sm">
          <span className="font-semibold">You pay in cash.</span> Give {formatGhs(Number(tripPayment!.amount_ghs))} to the driver
          and ask them to tap "I have received the cash" before you leave them. It then shows here as paid.
        </div>
      ) : null}

      {openIncidents.length > 0 ? (
        <div className="panel flex items-start gap-3 border-destructive/40 bg-destructive/5 p-5">
          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-destructive" aria-hidden />
          <p className="text-sm">
            <span className="font-semibold">
              The driver reported {openIncidents.length === 1 ? "a problem" : `${openIncidents.length} problems`}.
            </span>{" "}
            {truckStopped ? "The truck has stopped. " : "The truck can continue. "}
            See the details below and call the driver if needed.
          </p>
        </div>
      ) : null}

      {step ? (
        <section className="panel flex flex-wrap items-center justify-between gap-4 p-5">
          <p className="max-w-2xl text-sm">
            <span className="eyebrow mb-1 block">Next step</span>
            {step.text}
          </p>
          {step.action}
        </section>
      ) : null}

      {code ? (
        <div className="panel border-primary/40 bg-primary/5 p-6 text-center">
          <p className="eyebrow">Delivery code</p>
          <p className="mt-2 font-mono text-4xl font-extrabold tracking-[0.3em] tabular text-primary">{code}</p>
          <p className="mt-3 text-sm text-muted-foreground">
            Give this to the person receiving the cargo. Only share it once the goods are checked. The driver enters it to
            confirm delivery.
          </p>
        </div>
      ) : null}

      <RouteMap
        pickup={
          trip.pickup_lat && trip.pickup_lng
            ? { lat: trip.pickup_lat, lng: trip.pickup_lng, label: trip.pickup_location_text ?? undefined }
            : null
        }
        destination={
          trip.destination_lat && trip.destination_lng
            ? { lat: trip.destination_lat, lng: trip.destination_lng, label: trip.destination_text ?? undefined }
            : null
        }
        trail={trail}
        current={lastPing ? { lat: lastPing.latitude, lng: lastPing.longitude } : null}
        routeGeometry={route?.coordinates}
        routeDistanceKm={route?.distanceKm}
        routeDurationMin={route?.durationMin}
        heading={trip.status === "DRIVER_ACCEPTED" ? "pickup" : "destination"}
        lastUpdated={lastPing?.recorded_at ?? null}
        driver={
          people
            ? {
                name: people.driver_name ?? "Driver",
                phone: people.driver_phone ?? undefined,
                truckReg: people.truck_registration ?? undefined,
                truckType: people.truck_type ?? undefined,
              }
            : null
        }
        height={450}
      />

      {(incidents ?? []).length > 0 ? (
        <section className="panel p-6">
          <h2 className="text-base font-bold">Problems reported by the driver</h2>
          <IncidentList incidents={incidents ?? []} canAcknowledge={isCustomer || isAdmin} canResolve={isCustomer || isAdmin} />
        </section>
      ) : null}

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_320px]">
        <section className="panel p-6">
          <h2 className="text-base font-bold">Status history</h2>
          <ol className="mt-5 space-y-4">
            {(history ?? []).map((event) => (
              <li key={event.id} className="flex items-start gap-3">
                <span className="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full bg-primary" aria-hidden />
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold">{statusLabel(event.new_status)}</p>
                  {event.note ? <p className="mt-0.5 text-sm text-muted-foreground">{event.note}</p> : null}
                </div>
                <span className="shrink-0 font-mono text-xs tabular text-muted-foreground">{formatTime(event.created_at)}</span>
              </li>
            ))}
            {(history ?? []).length === 0 ? <li className="text-sm text-muted-foreground">No status events recorded yet.</li> : null}
          </ol>
        </section>

        <aside className="space-y-5">
          <section className="panel p-5">
            <h2 className="text-base font-bold">Driver and truck</h2>
            <dl className="mt-3 space-y-2 text-sm">
              <Row label="Cargo" value={shipment?.cargo_ref ?? "—"} mono />
              <Row label="Driver" value={people?.driver_name ?? "—"} />
              <Row label="Truck" value={people?.truck_registration ?? "—"} mono />
              <Row
                label="Type"
                value={people?.truck_type ? `${people.truck_type.replace(/_/g, " ").toLowerCase()} · ${people.truck_capacity_tons ?? "—"}T` : "—"}
              />
              <Row label="Price agreed" value={formatDateTime(trip.assigned_at)} />
              <Row label="Started" value={trip.started_at ? formatDateTime(trip.started_at) : "—"} />
            </dl>
            {people?.driver_phone ? (
              <Button asChild variant="outline" className="mt-4 w-full">
                <a href={`tel:${people.driver_phone}`}>
                  <Phone className="mr-2 h-4 w-4" />
                  Call driver · {people.driver_phone}
                </a>
              </Button>
            ) : null}
            {isAdmin || profile?.role === "CARGO_OWNER" ? <Contact label="Clearing agent" name={people?.agent_name} phone={people?.agent_phone} /> : null}
            {isAdmin ? <Contact label="Cargo owner" name={people?.customer_name} phone={people?.customer_phone} /> : null}
          </section>

          <section className="panel p-5">
            <h2 className="text-base font-bold">Payment</h2>
            <dl className="mt-3 space-y-2 text-sm">
              <Row label="Amount" value={tripPayment ? formatGhs(Number(tripPayment.amount_ghs)) : "—"} mono />
              <Row label="Paid by" value={payView?.isMine ? "You" : payView?.payer ? PAYER_LABEL[payView.payer] : "—"} />
              <Row label="Method" value={payView ? METHOD_LABEL[payView.method] : "—"} />
              <Row label="Status" value={payView?.statusText ?? "Not created yet"} />
              {payView?.isCash ? null : <Row label="Reference" value={tripPayment?.provider_reference ?? "—"} mono />}
            </dl>
            {isAgent && payView && !payView.isPaid && trip.status !== "CANCELLED" ? (
              <div className="mt-4 border-t border-border pt-4">
                <PaymentTermsPanel shipmentId={trip.shipment_id} />
              </div>
            ) : null}
            {canPay ? (
              <Button className="mt-4 w-full" onClick={openPay}>
                <CreditCard className="mr-2 h-4 w-4" />
                Pay now
              </Button>
            ) : null}
          </section>

          {isAgent && trip.status !== "CANCELLED" ? (
            <section className="panel p-5">
              <h2 className="mb-3 text-base font-bold">Cargo owner tracking</h2>
              <ShareTrackingPanel shipmentId={trip.shipment_id} cargoRef={shipment?.cargo_ref ?? trip.trip_ref} />
            </section>
          ) : null}

          {confirmsLoading ? <CancelTripButton tripId={trip.id} status={trip.status} /> : null}
          {isAdmin ? <AdminCancelTrip tripId={trip.id} status={trip.status} paidGhs={paymentSettled ? Number(tripPayment!.amount_ghs) : 0} /> : null}

          {shipment ? (
            <Button asChild variant="outline" className="w-full">
              <Link to={`/app/shipments/${shipment.id}`}>Open cargo record</Link>
            </Button>
          ) : null}
        </aside>
      </div>

      <MomoPaymentDialog
        open={paymentOpen}
        onOpenChange={setPaymentOpen}
        target={paymentTarget}
        onSettled={() => {
          void queryClient.invalidateQueries({ queryKey: ["trip-payment", trip.id] });
          void queryClient.invalidateQueries({ queryKey: ["payments"] });
          void queryClient.invalidateQueries({ queryKey: ["momo-transactions"] });
        }}
      />
    </div>
  );
}

function Row({ label, value, mono = false }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="shrink-0 text-muted-foreground">{label}</dt>
      <dd className={`min-w-0 truncate text-right font-medium ${mono ? "font-mono tabular" : ""}`}>{value}</dd>
    </div>
  );
}

function Contact({ label, name, phone }: { label: string; name: string | null | undefined; phone: string | null | undefined }) {
  if (!name && !phone) return null;
  return (
    <p className="mt-3 text-sm text-muted-foreground">
      {label}: {name ?? "—"}
      {phone ? (
        <>
          {" · "}
          <a href={`tel:${phone}`} className="font-medium text-primary hover:underline">
            {phone}
          </a>
        </>
      ) : null}
    </p>
  );
}
