import { Smartphone } from "lucide-react";
import { Link } from "react-router-dom";

import { Button } from "@/components/ui/button";
import { usePaymentRecipient } from "@/hooks/use-payments";

/** Tells a driver that customers can't pay them yet. Shows nothing while loading or once it is set up. */
export function MobileMoneyWarning() {
  const { data: recipient } = usePaymentRecipient();
  if (recipient !== null) return null;
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-lg border border-status-pending/40 bg-status-pending-bg p-4 text-sm">
      <Smartphone className="h-5 w-5 shrink-0 text-status-pending" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="font-semibold">Add your mobile money number</p>
        <p>The customer can't pay for your job by mobile money until you do.</p>
      </div>
      <Button asChild size="sm">
        <Link to="/app/driver/mobile-money">Add it now</Link>
      </Button>
    </div>
  );
}
