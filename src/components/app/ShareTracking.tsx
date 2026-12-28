import { CheckCircle2, Clock, Copy, Eye, Loader2, MessageCircle, Phone } from "lucide-react";
import { useState, type FormEvent } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useShareTracking, useShipmentTerms } from "@/hooks/use-transport";
import { describeError } from "@/lib/errors";

/** Clearing agent: give the cargo owner the same live view of the cargo and the driver. */
export function ShareTrackingPanel({ shipmentId, cargoRef }: { shipmentId: string; cargoRef: string }) {
  const { data: terms, isError, error } = useShipmentTerms(shipmentId);
  const share = useShareTracking();
  const [email, setEmail] = useState("");
  const [editing, setEditing] = useState(false);

  if (isError) return <p className="text-sm text-destructive">{describeError(error)}</p>;
  if (!terms) return null;

  async function handleShare(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    try {
      const state = await share.mutateAsync({ shipmentId, email: email.trim() });
      toast.success(
        state === "LINKED"
          ? "Shared. The cargo owner has been notified and can track now."
          : "Saved. The owner can track as soon as their account is approved. Send them the invitation.",
      );
      setEmail("");
      setEditing(false);
    } catch (err) {
      toast.error(describeError(err));
    }
  }

  const invitation =
    `Track your cargo ${cargoRef} on PortBackhaul: see the driver, the truck and where your goods are, from pickup to delivery. ` +
    `Register as a cargo owner with ${terms.owner_email ?? "your email"} here: ${window.location.origin}/register?role=CARGO_OWNER`;

  async function copyInvitation() {
    try {
      await navigator.clipboard.writeText(invitation);
      toast.success("Invitation copied.");
    } catch {
      toast.error("Could not copy. Use WhatsApp instead.");
    }
  }

  const showForm = terms.owner_state === "NONE" || editing;

  return (
    <div className="space-y-4">
      {terms.owner_state === "LINKED" ? (
        <div className="flex items-start gap-3">
          <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-status-verified" aria-hidden />
          <div className="min-w-0 text-sm">
            <p className="font-semibold">{terms.owner_name ?? "The cargo owner"} is tracking this cargo</p>
            <p className="text-muted-foreground">They see the same map, driver, truck and updates as you.</p>
            {terms.owner_phone ? (
              <a href={`tel:${terms.owner_phone}`} className="mt-1 inline-flex items-center gap-1.5 font-medium text-primary hover:underline">
                <Phone className="h-3.5 w-3.5" aria-hidden />
                {terms.owner_phone}
              </a>
            ) : null}
          </div>
        </div>
      ) : terms.owner_state === "INVITED" ? (
        <div className="space-y-3">
          <div className="flex items-start gap-3">
            <Clock className="mt-0.5 h-5 w-5 shrink-0 text-status-pending" aria-hidden />
            <div className="min-w-0 text-sm">
              <p className="break-words font-semibold">Waiting for {terms.owner_email}</p>
              <p className="text-muted-foreground">
                This owner has no approved account yet. Send the invitation. Tracking switches on by itself once their account
                is approved.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button asChild size="sm">
              <a href={`https://wa.me/?text=${encodeURIComponent(invitation)}`} target="_blank" rel="noreferrer">
                <MessageCircle className="mr-1.5 h-3.5 w-3.5" aria-hidden />
                Send on WhatsApp
              </a>
            </Button>
            <Button size="sm" variant="outline" onClick={() => void copyInvitation()}>
              <Copy className="mr-1.5 h-3.5 w-3.5" aria-hidden />
              Copy invitation
            </Button>
          </div>
        </div>
      ) : (
        <p className="flex items-start gap-3 text-sm text-muted-foreground">
          <Eye className="mt-0.5 h-5 w-5 shrink-0" aria-hidden />
          Let the owner follow the goods and the driver from pickup to delivery, just as you do.
        </p>
      )}

      {showForm ? (
        <form onSubmit={(e) => void handleShare(e)} className="space-y-1.5">
          <Label htmlFor="share-owner-email">Cargo owner's email</Label>
          <div className="flex gap-2">
            <Input
              id="share-owner-email"
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="owner@example.com"
            />
            <Button type="submit" disabled={share.isPending} className="shrink-0">
              {share.isPending ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : null}
              Share tracking
            </Button>
          </div>
        </form>
      ) : terms.owner_can_change ? (
        <button type="button" onClick={() => setEditing(true)} className="text-sm font-medium text-primary hover:underline">
          Wrong person? Change the email
        </button>
      ) : null}
    </div>
  );
}
