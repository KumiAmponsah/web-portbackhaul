import { Ban, Banknote, Loader2, RotateCcw } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/hooks/use-auth";
import {
  useAdminCancelTrip,
  useCancelPreview,
  useCancelTrip,
  useConfirmCashRefunded,
  useOpenRefunds,
  useTripCancellation,
  type CancelTerms,
  type TripCancellation,
} from "@/hooks/use-trip-money";
import { describeError } from "@/lib/errors";
import { formatDateTime, formatGhs } from "@/lib/format";
import { PAYER_LABEL } from "@/lib/payment";

const BEFORE_LOADING = ["ASSIGNED", "DRIVER_ACCEPTED", "DRIVER_ARRIVED"];
const FINISHED = ["DELIVERY_CONFIRMED", "COMPLETED", "CANCELLED"];

/** What cancelling does to the money, in one sentence. */
function moneyText(t: CancelTerms, driverAbsent: boolean): string {
  if (t.paid_ghs === 0) return "Nothing has been paid yet, so there is nothing to refund.";
  const refund = formatGhs(t.refund_ghs);
  const fee = formatGhs(t.driver_ghs);
  if (t.side === "DRIVER") {
    return t.method === "CASH"
      ? `You must give the customer back ${refund} in cash. They confirm it in the app, and you then owe no commission on this job.`
      : `The customer gets a full refund of ${refund}. You are not paid for this job.`;
  }
  const how = t.method === "CASH" ? `The driver must give back ${refund} in cash.` : `${refund} is refunded by mobile money to whoever paid.`;
  if (t.driver_ghs === 0) return how;
  return driverAbsent
    ? `${how} The driver's call-out fee of ${fee} is held until an administrator checks whether the truck came.`
    : `${how} The driver keeps a call-out fee of ${fee}, because the truck has already reached the pickup point.`;
}

/** Cancel button for the clearing agent or the driver. Only shows before loading starts. */
export function CancelTripButton({ tripId, status }: { tripId: string; status: string }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [absent, setAbsent] = useState(false);
  const preview = useCancelPreview(tripId, open);
  const cancel = useCancelTrip();
  const terms = preview.data;

  if (!BEFORE_LOADING.includes(status)) return null;

  async function handleCancel() {
    if (!reason.trim()) {
      toast.error("Say why you are cancelling.");
      return;
    }
    try {
      await cancel.mutateAsync({ tripId, reason: reason.trim(), driverAbsent: absent });
      toast.success("Job cancelled. Everyone has been told.");
      setOpen(false);
    } catch (error) {
      toast.error(describeError(error));
    }
  }

  return (
    <>
      <Button
        variant="outline"
        className="w-full border-destructive/40 text-destructive hover:bg-destructive/10 hover:text-destructive"
        onClick={() => setOpen(true)}
      >
        <Ban className="mr-2 h-4 w-4" aria-hidden />
        Cancel this job
      </Button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Cancel this job?</DialogTitle>
            <DialogDescription>You can't undo this. After loading starts, a job can no longer be cancelled here.</DialogDescription>
          </DialogHeader>

          {preview.isLoading ? (
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Working out the refund…
            </p>
          ) : preview.isError ? (
            <p className="text-sm text-destructive">{describeError(preview.error)}</p>
          ) : terms ? (
            <div className="space-y-4">
              <p className="rounded-lg border border-border bg-muted/40 p-4 text-sm">{moneyText(terms, absent)}</p>
              {terms.side === "AGENT" && terms.driver_ghs > 0 ? (
                <label className="flex items-start gap-3 text-sm">
                  <Checkbox checked={absent} onCheckedChange={(v) => setAbsent(v === true)} className="mt-0.5" />
                  <span>The driver marked arrival, but the truck is not here.</span>
                </label>
              ) : null}
              <div className="space-y-1.5">
                <Label htmlFor="cancel-reason">Why are you cancelling?</Label>
                <Textarea id="cancel-reason" value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
              </div>
            </div>
          ) : null}

          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setOpen(false)}>
              Keep the job
            </Button>
            <Button variant="destructive" onClick={() => void handleCancel()} disabled={!terms || cancel.isPending}>
              {cancel.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
              Cancel the job
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

function refundText(c: TripCancellation, mine: boolean): string {
  const left = formatGhs(c.refund_ghs - c.refunded_ghs);
  const who = mine ? "you" : c.payer_party ? `the ${PAYER_LABEL[c.payer_party].toLowerCase()}` : "the customer";
  switch (c.refund_status) {
    case "NONE":
      return c.paid_ghs > 0 ? "No refund is due." : "Nothing had been paid, so there is nothing to refund.";
    case "AWAITING_CASH":
      return `The driver must give ${who} back ${left} in cash.`;
    case "DONE":
      return c.method === "CASH" ? `${formatGhs(c.refund_ghs)} was given back to ${who} in cash.` : `${formatGhs(c.refund_ghs)} was refunded to ${who}. Your network may take a few days to show it.`;
    case "PROCESSING":
      return `Paystack is sending ${left} back to ${who}. This can take up to 10 working days.`;
    default:
      return `${left} will be refunded to ${who}. PortBackhaul is sending it.`;
  }
}

/** What happened to a cancelled job and its money. */
export function CancellationPanel({ tripId, status, agentId }: { tripId: string; status: string; agentId: string | null }) {
  const { profile } = useAuth();
  const { data: c } = useTripCancellation(tripId, status === "CANCELLED");
  const confirm = useConfirmCashRefunded();
  if (!c) return null;

  const mine = Boolean(profile) && (c.payer_id ?? agentId) === profile!.id;
  const by = { AGENT: "the clearing agent", DRIVER: "the driver", ADMIN: "an administrator" }[c.cancelled_by_role];

  async function handleConfirm() {
    try {
      await confirm.mutateAsync(tripId);
      toast.success("Thank you. The refund is recorded.");
    } catch (error) {
      toast.error(describeError(error));
    }
  }

  return (
    <section className="panel space-y-3 p-6">
      <h2 className="text-base font-bold">Job cancelled</h2>
      <p className="text-sm text-muted-foreground">
        Cancelled by {by} on {formatDateTime(c.created_at)}. Reason: {c.reason}
      </p>
      <p className="text-sm font-semibold">{refundText(c, mine)}</p>
      {c.driver_ghs > 0 ? (
        <p className="text-sm text-muted-foreground">
          Driver's call-out fee: {formatGhs(c.driver_ghs)}
          {c.driver_pay_status === "IN_REVIEW" ? ", held until an administrator checks." : c.driver_pay_status === "DUE" ? ", to be paid by PortBackhaul." : "."}
        </p>
      ) : null}
      {mine && c.refund_status === "AWAITING_CASH" ? (
        <Button onClick={() => void handleConfirm()} disabled={confirm.isPending}>
          {confirm.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Banknote className="mr-2 h-4 w-4" aria-hidden />}
          I have my cash back
        </Button>
      ) : null}
    </section>
  );
}

/** Reminds the payer, on their home page, of refunds that are not finished. */
export function OpenRefunds() {
  const { data } = useOpenRefunds();
  if (!data?.length) return null;
  return (
    <section className="panel divide-y divide-border">
      {data.map((r) => (
        <Link key={r.trip_id} to={`/app/trips/${r.trip_id}`} className="flex flex-wrap items-center justify-between gap-3 px-5 py-4 text-sm hover:bg-muted/40">
          <span className="flex items-center gap-2">
            <RotateCcw className="h-4 w-4 text-muted-foreground" aria-hidden />
            <span>
              <span className="font-mono font-bold">{r.trip?.trip_ref}</span> was cancelled. Refund of {formatGhs(r.refund_ghs - r.refunded_ghs)}
              {r.refund_status === "AWAITING_CASH" ? " due from the driver in cash." : " on its way."}
            </span>
          </span>
          <span className="font-semibold text-primary">{r.refund_status === "AWAITING_CASH" ? "Confirm when you have it" : "View"}</span>
        </Link>
      ))}
    </section>
  );
}

/** After loading there is no automatic refund: an administrator decides who gets what. */
export function AdminCancelTrip({ tripId, status, paidGhs }: { tripId: string; status: string; paidGhs: number }) {
  const { hasPermission } = useAuth();
  const [open, setOpen] = useState(false);
  const [refund, setRefund] = useState("0");
  const [driver, setDriver] = useState("0");
  const [reason, setReason] = useState("");
  const cancel = useAdminCancelTrip();
  if (!hasPermission("PAYMENT_MANAGE") || FINISHED.includes(status)) return null;

  const kept = paidGhs - Number(refund) - Number(driver);

  async function handleCancel() {
    try {
      await cancel.mutateAsync({ tripId, refund: Number(refund), driver: Number(driver), reason });
      toast.success("Job cancelled. Finish the payments under Cash & refunds.");
      setOpen(false);
    } catch (error) {
      toast.error(describeError(error));
    }
  }

  return (
    <>
      <Button variant="outline" className="w-full border-destructive/40 text-destructive" onClick={() => setOpen(true)}>
        <Ban className="mr-2 h-4 w-4" aria-hidden />
        Cancel job and decide refund
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Cancel this job?</DialogTitle>
            <DialogDescription>The customer has paid {formatGhs(paidGhs)}. Decide how it is shared. You can't undo this.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="ac-refund">Refund to whoever paid (GHS)</Label>
              <Input id="ac-refund" type="number" min={0} value={refund} onChange={(e) => setRefund(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="ac-driver">To the driver (GHS)</Label>
              <Input id="ac-driver" type="number" min={0} value={driver} onChange={(e) => setDriver(e.target.value)} />
            </div>
          </div>
          <p className={`text-sm ${kept < 0 ? "text-destructive" : "text-muted-foreground"}`}>
            {kept < 0 ? "That is more than the customer paid." : `Left over: ${formatGhs(kept)}`}
          </p>
          <div className="space-y-1.5">
            <Label htmlFor="ac-reason">Reason</Label>
            <Textarea id="ac-reason" value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
          </div>
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setOpen(false)}>
              Keep the job
            </Button>
            <Button variant="destructive" onClick={() => void handleCancel()} disabled={cancel.isPending || !(kept >= 0) || !reason.trim()}>
              Cancel the job
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
