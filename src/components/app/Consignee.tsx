import { Info } from "lucide-react";

import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { Payer, PaymentMethod } from "@/lib/payment";

export type OwnerState = "NONE" | "INVITED" | "LINKED";

/** What the agent must give about the consignee. A linked owner is already known and is told by the app. */
export function consigneeNeeds(payer: Payer | null, method: PaymentMethod | null, ownerState: OwnerState) {
  return {
    email: payer === "OWNER" && method === "MOMO" && ownerState === "NONE",
    contact: payer === "OWNER" && method === "CASH" && ownerState !== "LINKED",
  };
}

export function isPhone(value: string) {
  const digits = value.replace(/\D/g, "").length;
  return digits >= 9 && digits <= 15;
}

export function isEmail(value: string) {
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value.trim());
}

export function ConsigneeContactFields({
  idPrefix,
  name,
  phone,
  onName,
  onPhone,
  required,
}: {
  idPrefix: string;
  name: string;
  phone: string;
  onName: (value: string) => void;
  onPhone: (value: string) => void;
  required: boolean;
}) {
  const optional = required ? "" : " (optional)";
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <div className="space-y-1.5">
        <Label htmlFor={`${idPrefix}-name`}>Consignee name{optional}</Label>
        <Input id={`${idPrefix}-name`} value={name} onChange={(e) => onName(e.target.value)} required={required} />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={`${idPrefix}-phone`}>Consignee phone{optional}</Label>
        <Input
          id={`${idPrefix}-phone`}
          type="tel"
          value={phone}
          onChange={(e) => onPhone(e.target.value)}
          placeholder="e.g. 024 000 0000"
          required={required}
        />
      </div>
    </div>
  );
}

/** Cash with no linked owner: nobody but the agent can tell the consignee. */
export function TellConsigneeNotice({ name, phone }: { name?: string | null; phone?: string | null }) {
  return (
    <div className="flex items-start gap-2.5 rounded-lg border border-status-pending/40 bg-status-pending-bg p-3 text-sm text-status-pending">
      <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
      <p className="min-w-0">
        <span className="font-semibold">You must tell {name || "the consignee"} yourself.</span> PortBackhaul does not contact them
        about this payment. Tell them the price, and that they pay the driver in cash.
        {phone ? (
          <>
            {" "}
            Call{" "}
            <a href={`tel:${phone.replace(/[^\d+]/g, "")}`} className="font-semibold underline">
              {phone}
            </a>
            .
          </>
        ) : null}
      </p>
    </div>
  );
}
