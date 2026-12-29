import { CheckCircle2, Clock, Loader2, Smartphone, XCircle } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { toast } from "sonner";

import { QueryErrorState } from "@/components/QueryErrorState";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useAuth } from "@/hooks/use-auth";
import { useInitiateMomo, usePaymentProgress } from "@/hooks/use-payments";
import { checkWaitingPayment, isPayeeReady, remindDriver, requestNewPaymentCode, submitPaymentCode, type PaymentProgress } from "@/hooks/use-trip-money";
import { describeError } from "@/lib/errors";
import { formatGhs } from "@/lib/format";

const NETWORKS = [
  { value: "MTN", label: "MTN MoMo" },
  { value: "TELECEL", label: "Telecel Cash" },
  { value: "AIRTEL_TIGO", label: "AirtelTigo Money" },
];

const GH_PHONE_RE = /^(?:0|\+?233)?[235]\d{8}$/;

export interface MomoPaymentTarget {
  paymentId: string;
  amountGhs: number;
  label: string;
}

interface MomoPaymentDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  target: MomoPaymentTarget | null;
  onSettled?: () => void;
}

/**
 * opening: looking for a payment already waiting. driver_not_ready: the
 * driver has no mobile money number to be paid on. contacting: asking the
 * network. code: the payer types the SMS code. approve: the network asks for
 * the PIN on the payer's own phone. The PIN is never typed in this app.
 */
type Stage = "opening" | "driver_not_ready" | "form" | "contacting" | "code" | "approve" | "success" | "failed";

const NEW_CODE_AFTER_SECONDS = 60;

const NO_PROMPT_HELP: Record<string, string> = {
  MTN: "No prompt on your phone? Dial *170#, choose My Wallet, then My Approvals, and approve the payment there.",
};

export function MomoPaymentDialog({ open, onOpenChange, target, onSettled }: MomoPaymentDialogProps) {
  const { profile, user } = useAuth();
  const initiate = useInitiateMomo();

  const [stage, setStage] = useState<Stage>("opening");
  const [fullName, setFullName] = useState<string>(profile?.full_name ?? "");
  const [phone, setPhone] = useState<string>(profile?.phone ?? "");
  const [network, setNetwork] = useState<string>("MTN");
  const [email, setEmail] = useState<string>(user?.email ?? "");
  const [reference, setReference] = useState<string | null>(null);
  const [code, setCode] = useState<string>("");
  const [codeError, setCodeError] = useState<string | null>(null);
  const [asked, setAsked] = useState<boolean>(false);
  const [busy, setBusy] = useState<boolean>(false);
  const [waitSeconds, setWaitSeconds] = useState<number>(0);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const requestKey = useRef<string>(crypto.randomUUID());
  const opened = useRef<number>(0);

  const paymentId = target?.paymentId;
  const waiting = stage === "code" || stage === "approve";
  const { data: progress, isError: statusError, refetch: refetchStatus } = usePaymentProgress(
    paymentId,
    reference,
    open && waiting && !busy,
  );

  /** Moves the pop-up to the step the payment is really at. */
  function show(next: PaymentProgress) {
    if (next.reference) setReference(next.reference);
    if (next.status === "SUCCESS") {
      setStage("success");
      onSettled?.();
    } else if (next.status === "FAILED") {
      setErrorMessage(next.message ?? null);
      setStage("failed");
      onSettled?.();
    } else if (next.status === "PROCESSING") {
      setStage(next.needs_code ? "code" : "approve");
    } else {
      setStage("form");
    }
  }

  // Only when the pop-up opens: a refreshed profile must not restart a payment.
  useEffect(() => {
    const visit = ++opened.current;
    if (!open || !paymentId) return;
    setStage("opening");
    setReference(null);
    setCode("");
    setCodeError(null);
    setErrorMessage(null);
    setAsked(false);
    setBusy(false);
    setFullName(profile?.full_name ?? "");
    setPhone(profile?.phone ?? "");
    setEmail(user?.email ?? "");
    requestKey.current = crypto.randomUUID();
    // Closed too early last time? Carry on with that payment instead of starting again.
    void Promise.all([checkWaitingPayment(paymentId), isPayeeReady(paymentId)]).then(([found, ready]) => {
      if (visit !== opened.current) return;
      if (found && (found.status === "PROCESSING" || found.status === "SUCCESS")) {
        setWaitSeconds(secondsUntilNewCode(found));
        show(found);
      } else setStage(ready ? "form" : "driver_not_ready");
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, paymentId]);

  useEffect(() => {
    if (progress && progress.reference === reference && waiting && !busy) show(progress);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [progress]);

  useEffect(() => {
    if (stage !== "code" || waitSeconds <= 0) return;
    const id = window.setTimeout(() => setWaitSeconds((n) => n - 1), 1000);
    return () => window.clearTimeout(id);
  }, [stage, waitSeconds]);

  if (!target) return null;

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!fullName.trim()) {
      toast.error("Enter the name on the mobile money wallet.");
      return;
    }
    if (!GH_PHONE_RE.test(phone.trim())) {
      toast.error("Enter a valid Ghana mobile money number (e.g. 024 123 4567).");
      return;
    }
    if (!network) {
      toast.error("Choose your mobile money network.");
      return;
    }

    await startPayment();
  }

  async function startPayment() {
    if (!target) return;
    const visit = opened.current;
    // Shown at once, so nobody taps Pay again while the network answers.
    setStage("contacting");
    setErrorMessage(null);
    setCode("");
    setCodeError(null);
    try {
      // An earlier attempt may still be waiting, or may have gone through after all.
      const earlier = await checkWaitingPayment(target.paymentId);
      if (visit !== opened.current) return;
      if (earlier && (earlier.status === "SUCCESS" || earlier.status === "PROCESSING")) {
        setWaitSeconds(secondsUntilNewCode(earlier));
        show(earlier);
        return;
      }
      const result = await initiate.mutateAsync({
        paymentId: target.paymentId,
        fullName: fullName.trim(),
        phone: phone.trim(),
        momoNetwork: network,
        email: email.trim() || undefined,
        requestKey: requestKey.current,
      });
      if (visit !== opened.current) return;
      if (result.provider_configured === false) throw new Error("PAYMENT_NOT_CONFIGURED");
      setWaitSeconds(NEW_CODE_AFTER_SECONDS);
      if (result.status === "SUCCESS" || result.status === "FAILED") {
        show({ status: result.status, reference: result.reference, message: result.failure_reason });
        return;
      }
      // Does the network want the SMS code first, or straight to the PIN?
      const now = await checkWaitingPayment(target.paymentId);
      if (visit !== opened.current) return;
      show(now && now.status !== "NONE" ? now : { status: "PROCESSING", reference: result.reference });
    } catch (error) {
      if (visit !== opened.current) return;
      const message = describeError(error, "Could not start the payment.");
      if (message === describeError("RECIPIENT_REQUIRED")) {
        setStage("driver_not_ready");
        return;
      }
      setErrorMessage(message);
      setStage("failed");
    }
  }

  async function sendCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!target || busy) return;
    const visit = opened.current;
    setBusy(true);
    setCodeError(null);
    try {
      const next = await submitPaymentCode(target.paymentId, code);
      if (visit === opened.current) show(next);
    } catch (error) {
      if (visit !== opened.current) return;
      setCode("");
      setCodeError(describeError(error, "The code could not be sent. Please try again."));
    } finally {
      if (visit === opened.current) setBusy(false);
    }
  }

  /** ask: send the driver a notification. Otherwise only look again. */
  async function checkDriver(ask: boolean) {
    if (!target || busy) return;
    const visit = opened.current;
    setBusy(true);
    try {
      const ready = ask ? (await remindDriver(target.paymentId)).ready : await isPayeeReady(target.paymentId);
      if (visit !== opened.current) return;
      if (ready) setStage("form");
      else if (ask) setAsked(true);
      else toast.info("The driver has not added a number yet.");
    } catch (error) {
      if (visit === opened.current) toast.error(describeError(error));
    } finally {
      if (visit === opened.current) setBusy(false);
    }
  }

  async function newCode() {
    if (!target || busy) return;
    const visit = opened.current;
    setBusy(true);
    setCodeError(null);
    try {
      const dropped = await requestNewPaymentCode(target.paymentId);
      if (visit !== opened.current) return;
      if (dropped.status === "SUCCESS" || dropped.status === "PROCESSING") {
        show(dropped);
        return;
      }
      requestKey.current = crypto.randomUUID();
      setReference(null);
      // A payment carried on from earlier: make sure of the number before sending again.
      setStage("form");
      toast.info("Check the number and network, then tap the button to get a new code.");
    } catch (error) {
      if (visit === opened.current) setCodeError(describeError(error));
    } finally {
      if (visit === opened.current) setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-h-[90vh] max-w-md overflow-y-auto"
        // People leave to read the SMS: a stray tap outside must not close this.
        onInteractOutside={(event) => event.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Smartphone className="h-5 w-5 text-primary" aria-hidden />
            Pay {formatGhs(target.amountGhs)} · Mobile Money
          </DialogTitle>
          <DialogDescription>{target.label}</DialogDescription>
        </DialogHeader>

        {stage === "form" ? (
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="momo-name">Wallet holder name</Label>
              <Input
                id="momo-name"
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                autoComplete="name"
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="momo-phone">Mobile money number</Label>
              <Input
                id="momo-phone"
                type="tel"
                inputMode="tel"
                placeholder="024 123 4567"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                autoComplete="tel"
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="momo-network">Network</Label>
              <Select value={network} onValueChange={setNetwork}>
                <SelectTrigger id="momo-network" aria-label="Mobile money network">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {NETWORKS.map((item) => (
                    <SelectItem key={item.value} value={item.value}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="momo-email">Email (for the receipt)</Label>
              <Input
                id="momo-email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                autoComplete="email"
                required
              />
            </div>
            <Button type="submit" className="h-11 w-full" >
              Pay {formatGhs(target.amountGhs)}
            </Button>
            <p className="text-center text-xs text-muted-foreground">
              Next, you may get a code by SMS to type here. Then your network asks for your mobile money PIN on your phone.
              Never type your PIN on this page.
            </p>
          </form>
        ) : stage === "driver_not_ready" ? (
          <div className="space-y-4 py-2 text-center">
            <Clock className="mx-auto h-12 w-12 text-status-pending" aria-hidden />
            <div>
              <p className="text-lg font-bold">The driver can't be paid yet</p>
              <p className="mt-1 text-sm text-muted-foreground">
                {asked
                  ? "We have asked the driver to add their mobile money number. Come back and pay once they have added it."
                  : "The driver has not added the mobile money number their money goes to. You don't need to set up anything, and nothing has been taken from you."}
              </p>
            </div>
            <div className="flex flex-col gap-2">
              {asked ? null : (
                <Button className="w-full" onClick={() => void checkDriver(true)} disabled={busy}>
                  {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden /> : null}
                  Ask the driver to add it
                </Button>
              )}
              <Button variant="outline" className="w-full" onClick={() => void checkDriver(false)} disabled={busy}>
                Check again
              </Button>
            </div>
          </div>
        ) : stage === "opening" || stage === "contacting" ? (
          <div className="flex flex-col items-center gap-3 py-8 text-center" role="status">
            <Loader2 className="h-10 w-10 animate-spin text-primary" aria-hidden />
            <p className="font-semibold">{stage === "opening" ? "Checking this payment…" : "Contacting your network…"}</p>
            {stage === "contacting" ? (
              <p className="text-sm text-muted-foreground">This can take up to a minute. Please keep this window open and don't pay again.</p>
            ) : null}
          </div>
        ) : stage === "code" ? (
          <form onSubmit={sendCode} className="space-y-4">
            <p className="text-sm font-semibold text-primary">Step 1 of 2: enter the code from your SMS</p>
            <p className="text-sm text-muted-foreground">
              We asked your network to send a code to the mobile money number. The SMS can take a few minutes. Keep this window open.
            </p>
            <div className="space-y-1.5">
              <Label htmlFor="momo-code">Code from the SMS</Label>
              <Input
                id="momo-code"
                className="h-14 text-center font-mono text-2xl tracking-[0.4em]"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={8}
                placeholder="000000"
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
                disabled={busy}
                autoFocus
                aria-invalid={Boolean(codeError)}
                aria-describedby="momo-code-note"
              />
              {codeError ? (
                <p className="text-sm text-destructive" role="alert">
                  {codeError}
                </p>
              ) : null}
              <p id="momo-code-note" className="text-xs text-muted-foreground">
                This is not your mobile money PIN. Never type your PIN here.
              </p>
            </div>
            <Button type="submit" className="h-11 w-full" disabled={busy || code.length < 4}>
              {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden /> : null}
              {busy ? "Please wait…" : "Continue"}
            </Button>
            <Button type="button" variant="ghost" className="w-full" disabled={busy || waitSeconds > 0} onClick={() => void newCode()}>
              {waitSeconds > 0 ? `No SMS? Ask again in ${waitSeconds} seconds` : "No SMS? Get a new code"}
            </Button>
          </form>
        ) : stage === "approve" ? (
          <div className="space-y-4 py-2">
            <div className="flex flex-col items-center gap-3 text-center" role="status">
              <Smartphone className="h-12 w-12 animate-pulse text-primary" aria-hidden />
              <p className="text-lg font-bold">Enter your PIN on your phone</p>
              <p className="text-sm text-muted-foreground">
                Your network is asking you to approve {formatGhs(target.amountGhs)}. Type your mobile money PIN in the message on
                your phone, not here. You have about 3 minutes.
              </p>
            </div>
            <p className="rounded-lg border border-border bg-muted/40 p-3 text-sm">
              {NO_PROMPT_HELP[network] ?? "No prompt on your phone? Check that it has signal and that the number is right."}
            </p>
            <p className="flex items-center justify-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Waiting for your network. This page updates by itself.
            </p>
            {statusError ? (
              <QueryErrorState
                error={new Error("Could not reach the payment service.")}
                onRetry={() => void refetchStatus()}
                subject="payment status"
                compact
              />
            ) : null}
            {reference ? <p className="text-center font-mono text-xs text-muted-foreground">Reference: {reference}</p> : null}
          </div>
        ) : stage === "success" ? (
          <div className="space-y-4 py-2 text-center">
            <CheckCircle2 className="mx-auto h-12 w-12 text-status-verified" aria-hidden />
            <div>
              <p className="text-lg font-bold">Payment confirmed</p>
              <p className="mt-1 text-sm text-muted-foreground">
                {formatGhs(target.amountGhs)} received. PortBackhaul holds it until the cargo is delivered.
              </p>
            </div>
            <dl className="space-y-1 rounded-lg border border-border p-4 text-left text-sm">
              {reference ? (
                <div className="flex justify-between gap-3">
                  <dt className="text-muted-foreground">Reference</dt>
                  <dd className="font-mono tabular">{reference}</dd>
                </div>
              ) : null}
              <div className="flex justify-between gap-3">
                <dt className="text-muted-foreground">Amount paid</dt>
                <dd className="font-mono font-semibold tabular">{formatGhs(target.amountGhs)}</dd>
              </div>
            </dl>
            <Button className="w-full" onClick={() => onOpenChange(false)}>
              Done
            </Button>
          </div>
        ) : (
          <div className="space-y-4 py-2 text-center">
            <XCircle className="mx-auto h-12 w-12 text-status-danger" aria-hidden />
            <div>
              <p className="text-lg font-bold">Payment not completed</p>
              <p className="mt-1 text-sm text-muted-foreground">
                {errorMessage ?? "The charge was not approved or timed out. No money has left your wallet."}
              </p>
            </div>
            <div className="flex flex-col gap-2">
              <Button
                className="w-full"
                onClick={() => {
                  requestKey.current = crypto.randomUUID();
                  setStage("form");
                  setErrorMessage(null);
                  setReference(null);
                }}
              >
                Try again
              </Button>
              <Button variant="outline" className="w-full" onClick={() => onOpenChange(false)}>
                Close
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function secondsUntilNewCode(progress: PaymentProgress): number {
  if (!progress.started_at) return 0;
  const age = Math.floor((Date.now() - new Date(progress.started_at).getTime()) / 1000);
  return Math.min(NEW_CODE_AFTER_SECONDS, Math.max(0, NEW_CODE_AFTER_SECONDS - age));
}
