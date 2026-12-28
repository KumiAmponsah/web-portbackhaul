import { useEffect, useState } from "react";
import { Loader2, Smartphone } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useAuth } from "@/hooks/use-auth";
import { usePaymentRecipient, useSaveRecipient } from "@/hooks/use-payments";
import { describeError } from "@/lib/errors";

const NETWORKS = [
  { value: "MTN", label: "MTN MoMo" },
  { value: "TELECEL", label: "Telecel Cash" },
  { value: "AIRTEL_TIGO", label: "AirtelTigo Money" },
];

/** Where the driver's share of each paid trip is sent. Nobody can pay by mobile money until this is set. */
export function PayoutDetailsCard() {
  const { profile } = useAuth();
  const { data: recipient, isLoading, isError } = usePaymentRecipient();
  const save = useSaveRecipient();
  const [editing, setEditing] = useState(false);
  const [fullName, setFullName] = useState("");
  const [phone, setPhone] = useState("");
  const [network, setNetwork] = useState("MTN");

  useEffect(() => {
    setFullName(recipient?.full_name ?? profile?.full_name ?? "");
    setPhone(recipient?.phone ?? profile?.phone ?? "");
    setNetwork(recipient?.momo_provider ?? "MTN");
  }, [recipient, profile?.full_name, profile?.phone]);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!fullName.trim() || !phone.trim()) {
      toast.error("Enter the name on the mobile money account and its number.");
      return;
    }
    try {
      await save.mutateAsync({ fullName: fullName.trim(), phone: phone.trim(), momoNetwork: network });
      toast.success("Payout details saved.");
      setEditing(false);
    } catch (error) {
      toast.error(describeError(error));
    }
  }

  const showForm = editing || (!isLoading && !recipient);

  return (
    <section className="panel p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <span className="flex h-11 w-11 items-center justify-center rounded-lg bg-primary/10 text-primary">
            <Smartphone className="h-5 w-5" aria-hidden />
          </span>
          <div>
            <h2 className="text-base font-bold">Mobile money payout</h2>
            <p className="mt-0.5 text-sm text-muted-foreground">
              {isLoading
                ? "Loading…"
                : recipient
                  ? `${NETWORKS.find((n) => n.value === recipient.momo_provider)?.label ?? recipient.momo_provider} · ${recipient.phone} · ${recipient.full_name}`
                  : "Not set up. Nobody can pay for your trips by mobile money until you add it."}
            </p>
            {isError ? <p className="mt-1 text-xs text-destructive">Could not load your payout details.</p> : null}
          </div>
        </div>
        {recipient && !editing ? (
          <Button variant="outline" size="sm" onClick={() => setEditing(true)}>
            Change
          </Button>
        ) : null}
      </div>

      {showForm ? (
        <form onSubmit={(e) => void submit(e)} className="mt-5 grid gap-4 sm:grid-cols-3">
          <div>
            <Label htmlFor="payout-name">Name on the account</Label>
            <Input id="payout-name" className="mt-1" value={fullName} onChange={(e) => setFullName(e.target.value)} />
          </div>
          <div>
            <Label htmlFor="payout-phone">Mobile money number</Label>
            <Input
              id="payout-phone"
              className="mt-1"
              inputMode="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="024 123 4567"
            />
          </div>
          <div>
            <Label>Network</Label>
            <Select value={network} onValueChange={setNetwork}>
              <SelectTrigger className="mt-1">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {NETWORKS.map((n) => (
                  <SelectItem key={n.value} value={n.value}>
                    {n.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex gap-2 sm:col-span-3">
            <Button type="submit" disabled={save.isPending}>
              {save.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
              Save payout details
            </Button>
            {editing ? (
              <Button type="button" variant="ghost" onClick={() => setEditing(false)}>
                Cancel
              </Button>
            ) : null}
          </div>
        </form>
      ) : null}
    </section>
  );
}
