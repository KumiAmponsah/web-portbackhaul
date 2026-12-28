import { AlertTriangle, Loader2, Smartphone } from "lucide-react";
import { useEffect, useRef } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { useCheckCommissionPayment, useMyCommission, useStartCommissionPayment } from "@/hooks/use-trip-money";
import { describeError } from "@/lib/errors";
import { formatDate, formatGhs } from "@/lib/format";

const DUE_LABEL = { OWED: "Owed", PAID: "Paid", WAIVED: "Cancelled", VOID: "Not needed" } as const;

/** What the driver owes PortBackhaul from cash jobs, with a pay button. */
export function CommissionOwed() {
  const { data } = useMyCommission();
  const start = useStartCommissionPayment();
  const { mutateAsync: check, isPending: checking } = useCheckCommissionPayment();
  const [params, setParams] = useSearchParams();
  const checked = useRef(false);
  const returned = params.get("commission") === "1";

  // Back from Paystack, or an earlier payment is unfinished: ask Paystack what happened.
  useEffect(() => {
    if (checked.current || !data || !(returned || data.pending_reference)) return;
    checked.current = true;
    void check()
      .then(({ paid }) => {
        if (paid) toast.success("Commission paid. Thank you.");
        else if (returned) toast.info("Paystack has not confirmed the payment yet. Check again in a minute.");
      })
      .catch((error) => toast.error(describeError(error)));
    if (returned) setParams({}, { replace: true });
  }, [data, returned, check, setParams]);

  if (!data || (data.items.length === 0 && data.cash_to_return.length === 0)) return null;

  async function handlePay() {
    try {
      const { paid, url } = await start.mutateAsync();
      if (paid || !url) {
        toast.success("Commission already paid.");
        await check();
        return;
      }
      window.location.assign(url);
    } catch (error) {
      toast.error(describeError(error));
    }
  }

  return (
    <section className="panel p-6">
      <h2 className="text-base font-bold">Commission you owe PortBackhaul</h2>
      <p className="mt-1.5 text-sm text-muted-foreground">
        On cash jobs you hold the full amount, so you pay PortBackhaul its commission after delivery.
      </p>

      <CommissionWarning />

      <div className="mt-4 flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="font-mono text-3xl font-extrabold tabular">{formatGhs(data.to_pay_ghs)}</p>
          <p className="text-sm text-muted-foreground">
            {data.to_pay_ghs > 0 ? `Pay by ${formatDate(data.pay_by)}` : "Nothing to pay now"}
            {data.later_ghs > 0 ? `. Another ${formatGhs(data.later_ghs)} is due after delivery.` : ""}
          </p>
        </div>
        {data.to_pay_ghs > 0 ? (
          <Button size="lg" onClick={() => void handlePay()} disabled={start.isPending || checking}>
            {start.isPending || checking ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Smartphone className="mr-2 h-4 w-4" aria-hidden />}
            Pay with mobile money
          </Button>
        ) : null}
      </div>

      {data.items.length > 0 ? (
        <ul className="mt-5 divide-y divide-border border-t border-border">
          {data.items.map((item) => (
            <li key={item.trip_id} className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm">
              <div>
                <p className="font-mono font-bold">{item.trip_ref}</p>
                <p className="text-muted-foreground">
                  {item.rate_percent}% of {formatGhs(item.trip_amount_ghs)}
                </p>
              </div>
              <div className="flex items-center gap-3">
                <span className="font-mono font-bold tabular">{formatGhs(item.amount_ghs)}</span>
                <span className={item.status === "OWED" ? "font-semibold text-status-pending" : "text-muted-foreground"}>
                  {item.status === "OWED" && !item.due_at ? "After delivery" : DUE_LABEL[item.status]}
                </span>
              </div>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

/** Tells the driver why jobs are paused, or what is due soon. */
export function CommissionWarning({ linkToEarnings = false }: { linkToEarnings?: boolean }) {
  const { data } = useMyCommission();
  if (!data || (!data.blocked && data.to_pay_ghs <= 0 && data.cash_to_return.length === 0)) return null;
  return (
    <div
      className={`mt-4 flex flex-wrap items-center gap-3 rounded-lg border p-4 text-sm ${
        data.blocked ? "border-destructive/40 bg-destructive/5" : "border-status-pending/40 bg-status-pending-bg"
      }`}
    >
      <AlertTriangle className={`h-5 w-5 shrink-0 ${data.blocked ? "text-destructive" : "text-status-pending"}`} aria-hidden />
      <div className="min-w-0 flex-1 space-y-1">
        {data.blocked ? <p className="font-semibold">You can't price new jobs until this is settled.</p> : null}
        {data.to_pay_ghs > 0 ? (
          <p>
            Pay PortBackhaul {formatGhs(data.to_pay_ghs)} commission by {formatDate(data.pay_by)}.
          </p>
        ) : null}
        {data.cash_to_return.map((c) => (
          <p key={c.trip_id}>
            Give back {formatGhs(c.amount_ghs)} in cash for cancelled job {c.trip_ref}. The customer confirms it in the app.
          </p>
        ))}
      </div>
      {linkToEarnings && data.to_pay_ghs > 0 ? (
        <Button asChild size="sm">
          <Link to="/app/driver/earnings">Pay now</Link>
        </Button>
      ) : null}
    </div>
  );
}
