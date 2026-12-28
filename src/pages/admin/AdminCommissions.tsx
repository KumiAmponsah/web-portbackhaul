import { Banknote, Loader2, RotateCcw, Truck } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";

import { EmptyState } from "@/components/EmptyState";
import { PageHeader } from "@/components/PageHeader";
import { QueryErrorState } from "@/components/QueryErrorState";
import { Seo } from "@/components/Seo";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/hooks/use-auth";
import {
  useAdminCommissions,
  useAdminDriverPayments,
  useMarkDriverPaid,
  usePayDriver,
  useSendRefund,
  useSettleCancellation,
  useSettleCommission,
  type AdminCancellation,
  type AdminDriverPayment,
  type AdminDue,
} from "@/hooks/use-trip-money";
import { describeError } from "@/lib/errors";
import { formatDate, formatGhs } from "@/lib/format";
import { METHOD_LABEL } from "@/lib/payment";

const REFUND_LABEL: Record<AdminCancellation["refund_status"], string> = {
  NONE: "No refund",
  PENDING: "Waiting to be sent",
  PROCESSING: "Sent, Paystack is working on it",
  FAILED: "Failed",
  AWAITING_CASH: "Driver must return cash",
  DONE: "Refunded",
};

/** A decision that needs a short note, kept in the audit log. */
interface Decision {
  title: string;
  description: string;
  run: (note: string) => Promise<void>;
}

/** Commission owed on cash jobs, payments to drivers, and refunds for cancelled jobs. */
export default function AdminCommissions() {
  const { hasPermission } = useAuth();
  const canManage = hasPermission("PAYMENT_MANAGE");
  const { data, isLoading, isError, error, refetch } = useAdminCommissions();
  const settleDue = useSettleCommission();
  const settleCancel = useSettleCancellation();
  const sendRefund = useSendRefund();
  const driverPayments = useAdminDriverPayments();
  const payDriver = usePayDriver();
  const markDriverPaid = useMarkDriverPaid();
  const [decision, setDecision] = useState<Decision | null>(null);
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);

  const dues = data?.dues ?? [];
  const cancellations = data?.cancellations ?? [];
  const owed = dues.filter((d) => d.status === "OWED");
  const total = (rows: AdminDue[]) => rows.reduce((sum, d) => sum + Number(d.amount_ghs), 0);

  function ask(next: Decision) {
    setNote("");
    setDecision(next);
  }

  async function handleSave() {
    if (!decision) return;
    setSaving(true);
    try {
      await decision.run(note.trim());
      toast.success("Saved.");
      setDecision(null);
    } catch (err) {
      toast.error(describeError(err));
    } finally {
      setSaving(false);
    }
  }

  async function handleRefund(tripId: string) {
    try {
      const status = await sendRefund.mutateAsync(tripId);
      if (status === "DONE") toast.success("Refund complete.");
      else if (status === "PROCESSING") toast.success("Paystack has the refund. Check again later.");
      else if (status === "NEEDS_ATTENTION") toast.warning("Paystack needs the customer's details. Finish this refund in the Paystack dashboard.");
      else toast.error("The refund did not go through. See the note, then try again.");
    } catch (err) {
      toast.error(describeError(err));
    }
  }

  async function handlePayDriver(tripId: string) {
    try {
      const status = await payDriver.mutateAsync(tripId);
      if (status === "SUCCESS") toast.success("The driver has been paid.");
      else if (status === "PROCESSING") toast.success("Paystack is sending the money. Check again in a few minutes.");
      else if (status === "NEEDS_ATTENTION") toast.warning("Paystack wants you to approve this transfer. Open Transfers in the Paystack dashboard.");
      else toast.error("The payment did not go through. See the note, then try again.");
    } catch (err) {
      toast.error(describeError(err));
    }
  }

  return (
    <div className="mx-auto w-full max-w-[1200px] animate-fade space-y-8">
      <Seo title="Cash & refunds · PortBackhaul Admin" description="Commission owed and refunds." path="/admin/commissions" noIndex />
      <PageHeader
        eyebrow="Admin Dashboard"
        title="Cash & refunds"
        subtitle="Commission drivers owe, money to send to drivers, and refunds for cancelled jobs."
      />

      {isError ? (
        <div className="panel">
          <QueryErrorState error={error} onRetry={() => void refetch()} subject="commission and refunds" compact />
        </div>
      ) : isLoading ? (
        <div className="panel p-6 text-sm text-muted-foreground">Loading…</div>
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-3">
            <Total label="Owed by drivers" value={total(owed)} />
            <Total label="Late" value={total(owed.filter((d) => d.overdue))} danger />
            <Total label="Collected" value={total(dues.filter((d) => d.status === "PAID"))} />
          </div>

          <section>
            <h2 className="eyebrow mb-3">Commission on cash jobs ({owed.length} unpaid)</h2>
            <div className="panel divide-y divide-border">
              {dues.length === 0 ? (
                <EmptyState icon={Banknote} title="No cash jobs yet" description="When a driver receives cash, the commission they owe shows here." />
              ) : (
                dues.map((d) => (
                  <div key={d.id} className="flex flex-wrap items-center justify-between gap-4 px-5 py-4 text-sm">
                    <div className="min-w-0">
                      <Link to={`/app/trips/${d.trip_id}`} className="font-mono font-bold hover:underline">
                        {d.trip_ref}
                      </Link>
                      <p className="text-muted-foreground">
                        {d.driver_name ?? "Driver"} {d.driver_phone ? `· ${d.driver_phone}` : ""} · {d.rate_percent}% of {formatGhs(d.trip_amount_ghs)}
                      </p>
                      {d.note ? <p className="text-muted-foreground">{d.note}</p> : null}
                    </div>
                    <div className="flex flex-wrap items-center gap-3">
                      <span className="font-mono text-base font-bold tabular">{formatGhs(d.amount_ghs)}</span>
                      <span className={d.overdue ? "font-semibold text-destructive" : "text-muted-foreground"}>{dueText(d)}</span>
                      {canManage && d.status === "OWED" ? (
                        <>
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() =>
                              ask({
                                title: `Mark ${formatGhs(d.amount_ghs)} as received?`,
                                description: "Use this only when the driver paid you outside the app. Say how and when.",
                                run: (n) => settleDue.mutateAsync({ id: d.id, action: "PAID", note: n }),
                              })
                            }
                          >
                            Mark paid
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() =>
                              ask({
                                title: `Cancel this commission of ${formatGhs(d.amount_ghs)}?`,
                                description: "PortBackhaul gives up this money. Say why.",
                                run: (n) => settleDue.mutateAsync({ id: d.id, action: "WAIVED", note: n }),
                              })
                            }
                          >
                            Cancel it
                          </Button>
                        </>
                      ) : null}
                    </div>
                  </div>
                ))
              )}
            </div>
          </section>

          <section>
            <h2 className="eyebrow mb-3">Payments to drivers</h2>
            <div className="panel divide-y divide-border">
              {driverPayments.isError ? (
                <QueryErrorState error={driverPayments.error} onRetry={() => void driverPayments.refetch()} subject="payments to drivers" compact />
              ) : (driverPayments.data ?? []).length === 0 ? (
                <EmptyState icon={Truck} title="No payments yet" description="When a mobile money job is delivered, the driver's share shows here." />
              ) : (
                (driverPayments.data ?? []).map((d) => (
                  <div key={d.trip_id} className="flex flex-wrap items-center justify-between gap-4 px-5 py-4 text-sm">
                    <div className="min-w-0">
                      <Link to={`/app/trips/${d.trip_id}`} className="font-mono font-bold hover:underline">
                        {d.trip_ref}
                      </Link>
                      <p className="text-muted-foreground">
                        {d.driver_name ?? "Driver"} {d.driver_phone ? `· ${d.driver_phone}` : ""} · {formatDate(d.created_at)}
                      </p>
                      {Number(d.deducted_ghs) > 0 && d.transfer_status !== "FAILED" ? (
                        <p className="text-muted-foreground">
                          {formatGhs(d.deducted_ghs)} owed commission taken off, {formatGhs(d.sent_ghs)} sent
                        </p>
                      ) : null}
                      {d.note ? <p className="text-muted-foreground">Note: {d.note}</p> : null}
                    </div>
                    <div className="flex flex-wrap items-center gap-3">
                      <span className="font-mono text-base font-bold tabular">{formatGhs(d.amount_ghs)}</span>
                      <span className={d.transfer_status === "FAILED" ? "font-semibold text-destructive" : "text-muted-foreground"}>{paymentText(d)}</span>
                      {canManage && !["PAID", "CANCELLED"].includes(d.status) && !d.on_hold ? (
                        <Button size="sm" onClick={() => void handlePayDriver(d.trip_id)} disabled={payDriver.isPending}>
                          {d.status === "PROCESSING" ? "Check with Paystack" : "Send money"}
                        </Button>
                      ) : null}
                      {canManage && !["PAID", "CANCELLED", "PROCESSING"].includes(d.status) && !d.on_hold ? (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() =>
                            ask({
                              title: `Already paid ${d.driver_name ?? "the driver"}?`,
                              description: `Use this only when you already sent the money another way. Commission the driver owes is taken off the ${formatGhs(d.amount_ghs)}. Say how you paid.`,
                              run: (n) => markDriverPaid.mutateAsync({ tripId: d.trip_id, note: n }),
                            })
                          }
                        >
                          Paid another way
                        </Button>
                      ) : null}
                    </div>
                  </div>
                ))
              )}
            </div>
          </section>

          <section>
            <h2 className="eyebrow mb-3">Cancelled jobs ({cancellations.length})</h2>
            <div className="panel divide-y divide-border">
              {cancellations.length === 0 ? (
                <EmptyState icon={RotateCcw} title="No cancelled jobs" description="Cancelled jobs and their refunds show here." />
              ) : (
                cancellations.map((c) => {
                  const act = (action: Parameters<typeof settleCancel.mutateAsync>[0]["action"], title: string, description: string) =>
                    ask({ title, description, run: (n) => settleCancel.mutateAsync({ tripId: c.trip_id, action, note: n }) });
                  return (
                    <div key={c.trip_id} className="space-y-3 px-5 py-4 text-sm">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0">
                          <Link to={`/app/trips/${c.trip_id}`} className="font-mono font-bold hover:underline">
                            {c.trip_ref}
                          </Link>
                          <p className="text-muted-foreground">
                            {formatDate(c.created_at)} · by {{ AGENT: "clearing agent", DRIVER: "driver", ADMIN: "administrator" }[c.cancelled_by_role]} ·{" "}
                            {c.reason}
                          </p>
                          <p className="text-muted-foreground">
                            Paid {formatGhs(c.paid_ghs)} ({METHOD_LABEL[c.method].toLowerCase()}) by {c.payer_name ?? "the customer"}
                            {c.payer_phone ? ` · ${c.payer_phone}` : ""}
                          </p>
                        </div>
                        <div className="text-right">
                          <p className="font-mono text-base font-bold tabular">{formatGhs(c.refund_ghs)}</p>
                          <p className={c.refund_status === "FAILED" ? "font-semibold text-destructive" : "text-muted-foreground"}>
                            {REFUND_LABEL[c.refund_status]}
                          </p>
                        </div>
                      </div>
                      {c.refund_note ? <p className="text-muted-foreground">Note: {c.refund_note}</p> : null}
                      {c.driver_ghs > 0 ? (
                        <p>
                          Call-out fee for {c.driver_name ?? "the driver"}
                          {c.driver_phone ? ` (${c.driver_phone})` : ""}: <span className="font-semibold">{formatGhs(c.driver_ghs)}</span>
                          {c.driver_pay_status === "IN_REVIEW" ? ". The agent says the truck was not there." : c.driver_pay_status === "DUE" ? ". Not sent yet." : ". Settled."}
                        </p>
                      ) : null}
                      {canManage ? (
                        <div className="flex flex-wrap gap-2 empty:hidden">
                          {c.method === "MOMO" && ["PENDING", "FAILED", "PROCESSING"].includes(c.refund_status) ? (
                            <Button size="sm" onClick={() => void handleRefund(c.trip_id)} disabled={sendRefund.isPending}>
                              {sendRefund.isPending ? <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" /> : null}
                              {c.refund_status === "PROCESSING" ? "Check with Paystack" : "Send refund"}
                            </Button>
                          ) : null}
                          {["PENDING", "FAILED", "AWAITING_CASH"].includes(c.refund_status) ? (
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => act("REFUND_DONE", "Mark this refund as done?", "Use this only when the money was already returned another way, such as in the Paystack dashboard. Say how.")}
                            >
                              Refunded another way
                            </Button>
                          ) : null}
                          {c.driver_pay_status === "IN_REVIEW" ? (
                            <>
                              <Button size="sm" variant="outline" onClick={() => act("DRIVER_CAME", "The truck did come?", "The driver keeps the call-out fee. Say what you checked.")}>
                                Truck came: pay driver
                              </Button>
                              <Button size="sm" variant="outline" onClick={() => act("DRIVER_ABSENT", "The truck did not come?", "The call-out fee is added to the customer's refund. Say what you checked.")}>
                                Truck did not come: refund it
                              </Button>
                            </>
                          ) : null}
                          {c.driver_pay_status === "DUE" ? (
                            <Button size="sm" onClick={() => void handlePayDriver(c.trip_id)} disabled={payDriver.isPending}>
                              Send call-out fee
                            </Button>
                          ) : null}
                          {c.driver_pay_status === "DUE" ? (
                            <Button size="sm" variant="outline" onClick={() => act("DRIVER_PAID", "Call-out fee sent?", "Send the money to the driver first, then record the reference here.")}>
                              Fee sent another way
                            </Button>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  );
                })
              )}
            </div>
          </section>
        </>
      )}

      <Dialog open={Boolean(decision)} onOpenChange={(open) => !open && setDecision(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{decision?.title}</DialogTitle>
            <DialogDescription>{decision?.description}</DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="decision-note">Note</Label>
            <Textarea id="decision-note" value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} />
          </div>
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setDecision(null)}>
              Go back
            </Button>
            <Button onClick={() => void handleSave()} disabled={saving || !note.trim()}>
              {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
              Confirm
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function paymentText(d: AdminDriverPayment): string {
  if (d.status === "PAID") return "Paid";
  if (d.status === "CANCELLED") return "Cancelled";
  if (d.on_hold) return "On hold: open dispute";
  if (d.status === "PROCESSING") return "Being sent";
  return d.transfer_status === "FAILED" ? "Failed" : "Waiting to be sent";
}

function dueText(d: AdminDue): string {
  if (d.status === "PAID") return `Paid ${formatDate(d.settled_at)}`;
  if (d.status === "WAIVED") return "Cancelled";
  if (d.status === "VOID") return "Not needed";
  if (!d.due_at) return "Due after delivery";
  return `${d.overdue ? "Late since" : "Due"} ${formatDate(d.due_at)}`;
}

function Total({ label, value, danger = false }: { label: string; value: number; danger?: boolean }) {
  return (
    <div className="panel p-5">
      <p className="text-sm font-medium text-muted-foreground">{label}</p>
      <p className={`mt-1 font-mono text-2xl font-extrabold tabular ${danger && value > 0 ? "text-destructive" : ""}`}>{formatGhs(value)}</p>
    </div>
  );
}
