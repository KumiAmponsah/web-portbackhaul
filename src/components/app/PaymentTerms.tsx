import { Banknote, Building2, Loader2, Package, Smartphone, type LucideIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { useSetPaymentTerms, useShipmentTerms } from "@/hooks/use-transport";
import { describeError } from "@/lib/errors";
import { METHOD_LABEL, PAYER_LABEL, type Payer, type PaymentMethod } from "@/lib/payment";
import { cn } from "@/lib/utils";

function Choice({
  icon: Icon,
  title,
  hint,
  selected,
  onSelect,
}: {
  icon: LucideIcon;
  title: string;
  hint: string;
  selected: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      onClick={onSelect}
      className={cn(
        "flex items-start gap-3 rounded-lg border p-3.5 text-left transition-all",
        selected ? "border-primary bg-primary/5 ring-1 ring-primary" : "border-border hover:border-primary/40",
      )}
    >
      <Icon className={cn("mt-0.5 h-5 w-5 shrink-0", selected ? "text-primary" : "text-muted-foreground")} aria-hidden />
      <span className="min-w-0">
        <span className="block text-sm font-semibold">{title}</span>
        <span className="block text-xs text-muted-foreground">{hint}</span>
      </span>
    </button>
  );
}

/** One payer and one method. Radio groups, so "both" can never be chosen. */
export function PaymentTermsFields({
  payer,
  method,
  onPayer,
  onMethod,
}: {
  payer: Payer | null;
  method: PaymentMethod | null;
  onPayer: (payer: Payer) => void;
  onMethod: (method: PaymentMethod) => void;
}) {
  return (
    <div className="space-y-4">
      <div role="radiogroup" aria-label="Who pays the driver's price?">
        <p className="mb-2 text-sm font-medium">Who pays?</p>
        <div className="grid gap-2 sm:grid-cols-2">
          <Choice icon={Building2} title="I pay" hint="The clearing agent pays" selected={payer === "AGENT"} onSelect={() => onPayer("AGENT")} />
          <Choice icon={Package} title="Cargo owner pays" hint="Only the owner is asked to pay" selected={payer === "OWNER"} onSelect={() => onPayer("OWNER")} />
        </div>
      </div>
      <div role="radiogroup" aria-label="How is it paid?">
        <p className="mb-2 text-sm font-medium">How?</p>
        <div className="grid gap-2 sm:grid-cols-2">
          <Choice icon={Smartphone} title="Mobile money" hint="Paid in the app" selected={method === "MOMO"} onSelect={() => onMethod("MOMO")} />
          <Choice icon={Banknote} title="Cash" hint="Handed to the driver, who confirms it" selected={method === "CASH"} onSelect={() => onMethod("CASH")} />
        </div>
      </div>
    </div>
  );
}

/** Clearing agent: see and change who pays for a shipment. */
export function PaymentTermsPanel({ shipmentId, locked = false }: { shipmentId: string; locked?: boolean }) {
  const { data: terms } = useShipmentTerms(shipmentId);
  const save = useSetPaymentTerms();
  const [editing, setEditing] = useState(false);
  const [payer, setPayer] = useState<Payer | null>(null);
  const [method, setMethod] = useState<PaymentMethod | null>(null);

  useEffect(() => {
    if (editing) return;
    setPayer(terms?.payer ?? null);
    setMethod(terms?.payment_method ?? null);
  }, [terms?.payer, terms?.payment_method, editing]);

  if (!terms) return null;
  const isSet = Boolean(terms.payer && terms.payment_method);
  if (locked && !isSet) return null;

  async function handleSave() {
    if (!payer || !method) {
      toast.error("Choose who pays and how.");
      return;
    }
    try {
      await save.mutateAsync({ shipmentId, payer, method });
      toast.success(`${PAYER_LABEL[payer]} pays, ${METHOD_LABEL[method].toLowerCase()}.`);
      setEditing(false);
    } catch (error) {
      toast.error(describeError(error));
    }
  }

  if (isSet && !editing) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
        <p>
          <span className="font-semibold">{terms.payer === "AGENT" ? "You pay" : "The cargo owner pays"}</span>
          {terms.payment_method === "CASH" ? ", in cash to the driver" : ", by mobile money"}
          {terms.payer === "OWNER" && terms.payment_method === "MOMO" && terms.owner_state !== "LINKED" ? (
            <span className="mt-1 block text-status-pending">
              Share tracking with the owner first. They need their own account to pay by mobile money.
            </span>
          ) : null}
        </p>
        {!locked ? (
          <Button size="sm" variant="outline" onClick={() => setEditing(true)}>
            Change payer
          </Button>
        ) : null}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <PaymentTermsFields payer={payer} method={method} onPayer={setPayer} onMethod={setMethod} />
      <div className="flex gap-2">
        <Button size="sm" onClick={() => void handleSave()} disabled={save.isPending}>
          {save.isPending ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : null}
          Save payer
        </Button>
        {isSet ? (
          <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
            Cancel
          </Button>
        ) : null}
      </div>
    </div>
  );
}
