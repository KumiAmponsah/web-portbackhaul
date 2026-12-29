import QRCode from "qrcode";
import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  Banknote,
  CheckCircle2,
  Loader2,
  MoonStar,
  Navigation,
  Phone,
  QrCode,
  Upload,
} from "lucide-react";
import { Link, useParams } from "react-router-dom";
import { toast } from "sonner";

import { useLocationSharing } from "@/components/app/LocationSharing";
import { MobileMoneyWarning } from "@/components/app/MobileMoneyWarning";
import { IncidentList, ReportProblemDialog } from "@/components/app/TripIncidents";
import { CancelTripButton, CancellationPanel } from "@/components/app/TripCancellation";
import { PageHeader } from "@/components/PageHeader";
import { QueryErrorState } from "@/components/QueryErrorState";
import { RouteMap } from "@/components/RouteMap";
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
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useAuth } from "@/hooks/use-auth";
import { useShipment } from "@/hooks/use-shipments";
import { useConfirmCashReceived, useConfirmTripDelivery, useTripIncidents, useTripPeople } from "@/hooks/use-transport";
import { usePayDriver } from "@/hooks/use-trip-money";
import { useTripPaymentView } from "@/hooks/use-trip-payment";
import { useDriverAdvanceTrip, useTrip, useTripHistory, useTripLocations } from "@/hooks/use-trips";
import { useRoute } from "@/hooks/use-route";
import { supabase } from "@/integrations/supabase/client";
import { describeError } from "@/lib/errors";
import { formatGhs, formatTime, formatWeight } from "@/lib/format";
import { PAYER_LABEL } from "@/lib/payment";
import { statusLabel } from "@/lib/status";

const TRACKED_STATUSES = ["DRIVER_ACCEPTED", "DRIVER_ARRIVED", "LOADING", "LOADED", "IN_TRANSIT", "ARRIVED_DESTINATION"];

export default function DriverTrip() {
  const { id } = useParams<{ id: string }>();
  const { user } = useAuth();

  const { data: trip, isLoading, isError, error, refetch } = useTrip(id);
  const { data: shipment } = useShipment(trip?.shipment_id);
  const { data: history } = useTripHistory(id);
  const { data: locations } = useTripLocations(id);
  const { data: people } = useTripPeople(id);
  const { data: incidents } = useTripIncidents(id);
  const { payment, view: payView } = useTripPaymentView(trip);
  const payDriver = usePayDriver();
  const confirmCash = useConfirmCashReceived();
  const sharingCtx = useLocationSharing();

  const { data: route } = useRoute(
    trip?.pickup_lat && trip?.pickup_lng ? { lat: trip.pickup_lat, lng: trip.pickup_lng } : null,
    trip?.destination_lat && trip?.destination_lng ? { lat: trip.destination_lat, lng: trip.destination_lng } : null,
  );

  const advance = useDriverAdvanceTrip();
  const confirmDelivery = useConfirmTripDelivery();

  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [otp, setOtp] = useState("");
  const [receiverName, setReceiverName] = useState("");
  const [evidence, setEvidence] = useState<string[]>([]);
  const [uploading, setUploading] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);
  const [cashOpen, setCashOpen] = useState(false);

  const isTracked = trip ? TRACKED_STATUSES.includes(trip.status) : false;
  // The provider shares the driver's single active trip; this page shows it when it's this trip.
  const thisTripShared = Boolean(sharingCtx && trip && sharingCtx.tripId === trip.id);
  const sharing = thisTripShared && Boolean(sharingCtx?.sharing);

  const trail = useMemo(() => (locations ?? []).map((l) => ({ lat: l.latitude, lng: l.longitude })), [locations]);
  const dbPing = locations?.[locations.length - 1] ?? null;
  const displayPos =
    (thisTripShared ? sharingCtx?.livePos : null) ?? (dbPing ? { lat: dbPing.latitude, lng: dbPing.longitude } : null);
  const lastUpdated = dbPing?.recorded_at ?? null;
  const openIncidents = (incidents ?? []).filter((i) => i.status !== "RESOLVED").length;

  useEffect(() => {
    if (!trip?.id) return;
    let cancelled = false;
    void (async () => {
      const { data, error: qrError } = await supabase
        .from("qr_tokens")
        .select("token, expires_at")
        .eq("trip_id", trip.id)
        .is("revoked_at", null)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (qrError || !data?.token || cancelled) return;
      const url = await QRCode.toDataURL(`${window.location.origin}/app/check-truck/${encodeURIComponent(data.token)}`, {
        width: 320,
        margin: 1,
        color: { dark: "#1B263B", light: "#FFFFFF" },
      });
      if (!cancelled) setQrDataUrl(url);
    })();
    return () => {
      cancelled = true;
    };
  }, [trip?.id]);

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
        <h1 className="text-lg font-bold">Trip not available</h1>
        <Button asChild className="mt-5" variant="outline">
          <Link to="/app/driver">Back to jobs</Link>
        </Button>
      </div>
    );
  }

  async function handleAdvance(action: string) {
    try {
      await advance.mutateAsync({ tripId: trip!.id, action });
      toast.success("Trip updated");
      if (action === "START_TRIP") sharingCtx?.resume();
    } catch (err) {
      toast.error(describeError(err));
    }
  }

  async function handleCashReceived() {
    try {
      await confirmCash.mutateAsync(trip!.id);
      toast.success("Cash payment recorded. The agent and the cargo owner have been told.");
    } catch (err) {
      toast.error(describeError(err));
    }
  }

  async function handleEvidenceUpload(file: File) {
    setUploading(true);
    try {
      const ext = file.name.split(".").pop() ?? "jpg";
      const path = `${user!.id}/delivery/${trip!.id}-${Date.now()}.${ext}`;
      const { error: uploadError } = await supabase.storage.from("delivery-evidence").upload(path, file);
      if (uploadError) throw new Error(describeError(uploadError));
      setEvidence((prev) => [...prev, path]);
      toast.success("Evidence uploaded");
    } catch (err) {
      toast.error(describeError(err, "Upload failed."));
    } finally {
      setUploading(false);
    }
  }

  async function handleConfirmDelivery() {
    if (!otp.trim() || !receiverName.trim()) {
      toast.error("Enter the receiver's name and the delivery code they were given.");
      return;
    }
    try {
      await confirmDelivery.mutateAsync({
        tripId: trip!.id,
        code: otp.trim(),
        receiverName: receiverName.trim(),
        evidence,
      });
      if (payView?.isCash) {
        toast.success("Delivery confirmed. See Earnings for the commission to pay.");
      } else {
        toast.success("Delivery confirmed. Your money is on its way.");
        // If this fails, the driver can ask again under Earnings and an administrator sees it.
        payDriver.mutate(trip!.id, { onError: (err) => toast.error(describeError(err)) });
      }
      setOtp("");
    } catch (err) {
      toast.error(describeError(err));
    }
  }

  const nextAction =
    trip.status === "DRIVER_ACCEPTED"
      ? { action: "CONFIRM_ARRIVAL", label: "I have arrived at pickup" }
      : trip.status === "LOADED"
        ? { action: "START_TRIP", label: "Start trip" }
        : trip.status === "IN_TRANSIT"
          ? { action: "ARRIVED_DESTINATION", label: "I have arrived at the destination" }
          : null;

  const loaderName = people?.agent_name ?? people?.customer_name ?? "the clearing agent";

  return (
    <div className="mx-auto w-full max-w-[900px] animate-fade space-y-6">
      <Seo title={`${trip.trip_ref} · PortBackhaul`} description="Driver trip." path={`/app/driver/trip/${trip.id}`} noIndex />
      <Link to="/app/driver" className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-3.5 w-3.5" aria-hidden /> Back to jobs
      </Link>

      <PageHeader
        title={
          <span className="flex flex-wrap items-center gap-3">
            <span className="font-mono tabular">{trip.trip_ref}</span>
            <StatusBadge status={trip.status} raw className="text-xs" />
          </span>
        }
        subtitle={`${trip.pickup_location_text} → ${trip.destination_text}`}
        meta={<span className="font-mono text-lg font-extrabold tabular text-primary">{formatGhs(trip.transport_fee_ghs)}</span>}
      />

      <section className="panel p-5">
        <dl className="grid grid-cols-2 gap-4 text-sm sm:grid-cols-4">
          <Field label="Cargo" value={shipment?.description ?? "—"} />
          <Field label="Weight" value={formatWeight(shipment?.weight_kg ?? null)} />
          <Field label="Container" value={shipment?.container_number ?? "—"} mono />
          <Field label="Truck" value={people?.truck_registration ?? "—"} mono />
        </dl>
        {people ? (
          <div className="mt-4 flex flex-wrap gap-2 border-t border-border pt-4">
            {[
              { name: people.customer_name, phone: people.customer_phone, role: "Cargo owner" },
              { name: people.agent_name, phone: people.agent_phone, role: "Clearing agent" },
            ]
              .filter((p) => p.name || p.phone)
              .map((p) => (
                <Button key={p.role} asChild={Boolean(p.phone)} variant="outline" size="sm" disabled={!p.phone}>
                  {p.phone ? (
                    <a href={`tel:${p.phone}`}>
                      <Phone className="mr-1.5 h-3.5 w-3.5" aria-hidden />
                      {p.role}: {p.name ?? p.phone}
                    </a>
                  ) : (
                    <span>
                      {p.role}: {p.name}
                    </span>
                  )}
                </Button>
              ))}
          </div>
        ) : null}
      </section>

      <CancellationPanel tripId={trip.id} status={trip.status} agentId={trip.clearing_agent_id} />

      {payView && !payView.isCash && !payView.isPaid && trip.status !== "CANCELLED" ? <MobileMoneyWarning /> : null}

      {payView && payment ? (
        <section className="panel flex flex-wrap items-center justify-between gap-4 p-5">
          <div className="min-w-0 text-sm">
            <h2 className="eyebrow mb-1">Payment</h2>
            <p className="font-semibold">
              {payView.payer ? PAYER_LABEL[payView.payer] : "The customer"} pays {formatGhs(Number(payment.amount_ghs))}{" "}
              {payView.isCash ? "in cash" : "by mobile money"}
            </p>
            <p className={payView.isPaid ? "text-status-verified" : "text-muted-foreground"}>{payView.statusText}</p>
          </div>
          {payView.isCash && !payView.isPaid && trip.status !== "CANCELLED" ? (
            <Button variant="outline" onClick={() => setCashOpen(true)} disabled={confirmCash.isPending}>
              <Banknote className="mr-2 h-4 w-4" aria-hidden />
              I have received the cash
            </Button>
          ) : null}
        </section>
      ) : null}

      {nextAction ? (
        <Button
          size="lg"
          className="h-16 w-full text-lg"
          onClick={() => void handleAdvance(nextAction.action)}
          disabled={advance.isPending}
        >
          {advance.isPending ? <Loader2 className="mr-2 h-5 w-5 animate-spin" /> : <CheckCircle2 className="mr-2 h-5 w-5" />}
          {nextAction.label}
        </Button>
      ) : null}

      {trip.status === "DRIVER_ARRIVED" || trip.status === "LOADING" ? (
        <div className="panel bg-status-pending-bg p-5 text-center">
          <p className="text-sm font-semibold text-status-pending">
            {trip.status === "DRIVER_ARRIVED"
              ? `Waiting for ${loaderName} to confirm that loading has started. Show them the QR code below.`
              : `Loading in progress. ${loaderName} confirms when the truck is fully loaded, then you can start the trip.`}
          </p>
        </div>
      ) : null}

      {isTracked ? (
        <Button
          size="lg"
          variant="outline"
          className="h-14 w-full border-destructive/40 text-base text-destructive hover:bg-destructive/10 hover:text-destructive"
          onClick={() => setReportOpen(true)}
        >
          <AlertTriangle className="mr-2 h-5 w-5" aria-hidden />
          Report a problem with the truck or trip
        </Button>
      ) : null}

      <CancelTripButton tripId={trip.id} status={trip.status} />

      {(incidents ?? []).length > 0 ? (
        <section className="panel p-6">
          <h2 className="text-base font-bold">
            Reported problems{openIncidents > 0 ? ` (${openIncidents} open)` : ""}
          </h2>
          <IncidentList incidents={incidents ?? []} canResolve />
        </section>
      ) : null}

      {isTracked ? (
        <section className="panel p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-bold">Live tracking</h2>
              <p className="mt-1 text-sm text-muted-foreground">
                {!thisTripShared
                  ? "Location is shared for your current active trip."
                  : sharing
                    ? sharingCtx?.state === "denied"
                      ? "Location access is blocked. Allow it for this site in your phone settings."
                      : "Your location is shared with the clearing agent and the cargo owner. Keep PortBackhaul open on screen while driving."
                    : "Location sharing is paused. The clearing agent and the cargo owner cannot see where the cargo is."}
              </p>
            </div>
            {thisTripShared ? (
              <div className="flex flex-wrap gap-2">
                {sharing ? (
                  <Button variant="secondary" onClick={() => sharingCtx?.setDrivingMode(true)}>
                    <MoonStar className="mr-2 h-4 w-4" />
                    Driving mode
                  </Button>
                ) : null}
                <Button
                  variant={sharing ? "outline" : "default"}
                  onClick={() => (sharing ? sharingCtx?.pause() : sharingCtx?.resume())}
                >
                  <Navigation className="mr-2 h-4 w-4" />
                  {sharing ? "Pause sharing" : "Share my location"}
                </Button>
              </div>
            ) : null}
          </div>

          <RouteMap
            className="mt-5"
            pickup={
              trip.pickup_lat !== null && trip.pickup_lng !== null
                ? { lat: trip.pickup_lat, lng: trip.pickup_lng, label: trip.pickup_location_text ?? undefined }
                : null
            }
            destination={
              trip.destination_lat !== null && trip.destination_lng !== null
                ? { lat: trip.destination_lat, lng: trip.destination_lng, label: trip.destination_text ?? undefined }
                : null
            }
            trail={trail}
            current={displayPos}
            routeGeometry={route?.coordinates}
            routeDistanceKm={route?.distanceKm}
            routeDurationMin={route?.durationMin}
            heading={trip.status === "DRIVER_ACCEPTED" ? "pickup" : "destination"}
            lastUpdated={lastUpdated}
            height={280}
          />
        </section>
      ) : null}

      {trip.status === "ARRIVED_DESTINATION" ? (
        <section className="panel p-6">
          <h2 className="text-base font-bold">Confirm delivery</h2>
          <p className="mt-1.5 text-sm text-muted-foreground">
            Ask the clearing agent or the cargo owner for the 6-digit delivery code. They get it in the app once you mark arrival. Then record who
            received the cargo.
          </p>
          <div className="mt-5 space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="receiver">Receiver name</Label>
              <Input id="receiver" className="h-12" value={receiverName} onChange={(e) => setReceiverName(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="otp">Delivery code</Label>
              <Input
                id="otp"
                className="h-12 font-mono text-lg tracking-[0.3em]"
                maxLength={6}
                inputMode="numeric"
                autoComplete="one-time-code"
                value={otp}
                onChange={(e) => setOtp(e.target.value.replace(/\D/g, ""))}
                placeholder="000000"
              />
            </div>
            <div>
              <Label htmlFor="evidence" className="mb-1.5 block">
                Delivery evidence ({evidence.length})
              </Label>
              <input
                id="evidence"
                type="file"
                accept="image/*,application/pdf"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) void handleEvidenceUpload(file);
                  e.target.value = "";
                }}
              />
              <Button
                type="button"
                variant="outline"
                className="h-12 w-full"
                onClick={() => document.getElementById("evidence")?.click()}
                disabled={uploading}
              >
                {uploading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Upload className="mr-2 h-4 w-4" />}
                Upload photo or document
              </Button>
            </div>
            <Button
              size="lg"
              className="h-14 w-full text-base"
              onClick={() => void handleConfirmDelivery()}
              disabled={confirmDelivery.isPending}
            >
              {confirmDelivery.isPending ? (
                <Loader2 className="mr-2 h-5 w-5 animate-spin" />
              ) : (
                <CheckCircle2 className="mr-2 h-5 w-5" />
              )}
              Confirm delivery
            </Button>
          </div>
        </section>
      ) : null}

      {["ASSIGNED", "DRIVER_ACCEPTED", "DRIVER_ARRIVED", "LOADING"].includes(trip.status) ? (
        <section className="panel p-6 text-center">
          <h2 className="flex items-center justify-center gap-2 text-base font-bold">
            <QrCode className="h-5 w-5" aria-hidden /> Show this before loading
          </h2>
          <p className="mx-auto mt-2 max-w-sm text-sm text-muted-foreground">
            At the loading point, let the clearing agent point their phone's camera at this code. It shows them that you and your
            truck are the right ones for this job.
          </p>
          {qrDataUrl ? (
            <img
              src={qrDataUrl}
              alt={`Verification QR code for trip ${trip.trip_ref}`}
              className="mx-auto mt-5 h-64 w-64 rounded-lg border border-border"
            />
          ) : (
            <div className="mx-auto mt-5 flex h-64 w-64 items-center justify-center rounded-lg border border-dashed border-border text-sm text-muted-foreground">
              No code yet
            </div>
          )}
        </section>
      ) : null}

      {(history ?? []).length > 0 ? (
        <section className="panel p-6">
          <h2 className="text-base font-bold">Trip history</h2>
          <ol className="mt-4 space-y-3">
            {(history ?? []).map((event) => (
              <li key={event.id} className="flex items-start gap-3 text-sm">
                <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-primary" aria-hidden />
                <span className="min-w-0 flex-1">
                  <span className="font-semibold">{statusLabel(event.new_status)}</span>
                  {event.note ? <span className="block text-muted-foreground">{event.note}</span> : null}
                </span>
                <span className="shrink-0 font-mono text-xs tabular text-muted-foreground">{formatTime(event.created_at)}</span>
              </li>
            ))}
          </ol>
        </section>
      ) : null}

      <AlertDialog open={cashOpen} onOpenChange={setCashOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Received {payment ? formatGhs(Number(payment.amount_ghs)) : ""} in cash?</AlertDialogTitle>
            <AlertDialogDescription>
              Count the money first. The clearing agent and the cargo owner are told, and you can't undo this. You pay PortBackhaul its
              commission after delivery.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Not yet</AlertDialogCancel>
            <AlertDialogAction onClick={() => void handleCashReceived()}>Yes, I have it</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <ReportProblemDialog
        tripId={trip.id}
        open={reportOpen}
        onOpenChange={setReportOpen}
        position={displayPos}
      />
    </div>
  );
}

function Field({ label, value, mono = false }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="min-w-0">
      <dt className="eyebrow mb-0.5">{label}</dt>
      <dd className={`truncate font-medium ${mono ? "font-mono tabular" : ""}`}>{value}</dd>
    </div>
  );
}
