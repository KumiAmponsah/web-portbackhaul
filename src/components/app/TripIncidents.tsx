import { useState } from "react";
import { AlertTriangle, CheckCircle2, Eye, Loader2, MapPin } from "lucide-react";
import { Link } from "react-router-dom";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import {
  INCIDENT_CATEGORIES,
  incidentLabel,
  useReportIncident,
  useUpdateIncident,
  type TripIncident,
} from "@/hooks/use-transport";
import { describeError } from "@/lib/errors";
import { formatDateTime } from "@/lib/format";

/** Driver tells the clearing agent, the cargo owner and the administrators that something is wrong with the truck or trip. */
export function ReportProblemDialog({
  tripId,
  open,
  onOpenChange,
  position,
}: {
  tripId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  position: { lat: number; lng: number } | null;
}) {
  const report = useReportIncident();
  const [category, setCategory] = useState("BREAKDOWN");
  const [description, setDescription] = useState("");
  const [locationText, setLocationText] = useState("");
  const [canContinue, setCanContinue] = useState(false);

  async function submit() {
    if (!description.trim()) {
      toast.error("Say briefly what happened.");
      return;
    }
    try {
      await report.mutateAsync({
        tripId,
        category,
        description: description.trim(),
        canContinue,
        locationText: locationText.trim() || undefined,
        lat: position?.lat ?? null,
        lng: position?.lng ?? null,
      });
      toast.success("Problem reported. The clearing agent, the cargo owner and PortBackhaul have been notified.");
      setDescription("");
      setLocationText("");
      setCanContinue(false);
      onOpenChange(false);
    } catch (error) {
      toast.error(describeError(error));
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <AlertTriangle className="h-5 w-5 text-destructive" aria-hidden />
            Report a problem
          </DialogTitle>
          <DialogDescription>
            The clearing agent, the cargo owner and the PortBackhaul team are told straight away, with your last location. Report any stop or
            route change here so nobody thinks the cargo is being diverted.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div>
            <Label>What happened?</Label>
            <Select value={category} onValueChange={setCategory}>
              <SelectTrigger className="mt-1 h-12">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {INCIDENT_CATEGORIES.map((c) => (
                  <SelectItem key={c.value} value={c.value}>
                    {c.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label htmlFor="incident-desc">Details</Label>
            <Textarea
              id="incident-desc"
              className="mt-1"
              rows={4}
              maxLength={2000}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="e.g. Gearbox failed. Waiting for a mechanic, about 3 hours."
            />
          </div>
          <div>
            <Label htmlFor="incident-place">Where are you? (optional)</Label>
            <Input
              id="incident-place"
              className="mt-1"
              value={locationText}
              onChange={(e) => setLocationText(e.target.value)}
              placeholder="e.g. Kasoa toll booth, heading west"
            />
            <p className="mt-1 flex items-center gap-1 text-xs text-muted-foreground">
              <MapPin className="h-3 w-3" aria-hidden />
              {position ? "Your GPS position is attached." : "Your last shared GPS position will be attached."}
            </p>
          </div>
          <label className="flex items-start gap-3 rounded-md border border-border p-3 text-sm">
            <Checkbox checked={canContinue} onCheckedChange={(v) => setCanContinue(v === true)} className="mt-0.5" />
            <span>
              <span className="font-semibold">The truck can still continue</span>
              <span className="block text-muted-foreground">Leave unticked if the truck has stopped.</span>
            </span>
          </label>
        </div>

        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button variant="destructive" onClick={() => void submit()} disabled={report.isPending}>
            {report.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
            Send report
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const STATUS_STYLE: Record<TripIncident["status"], string> = {
  OPEN: "bg-destructive/10 text-destructive",
  ACKNOWLEDGED: "bg-status-pending-bg text-status-pending",
  RESOLVED: "bg-status-verified-bg text-status-verified",
};

/**
 * Reported problems for a trip.
 * canAcknowledge: customers and admins mark a report as seen.
 * canResolve: anyone on the trip can mark it solved.
 */
export function IncidentList({
  incidents,
  canAcknowledge = false,
  canResolve = false,
  showTrip,
}: {
  incidents: (TripIncident & { trip?: { trip_ref: string } | null })[];
  canAcknowledge?: boolean;
  canResolve?: boolean;
  showTrip?: boolean;
}) {
  const update = useUpdateIncident();
  const [busy, setBusy] = useState<string | null>(null);

  async function setStatus(incident: TripIncident, status: "ACKNOWLEDGED" | "RESOLVED") {
    let note: string | undefined;
    if (status === "RESOLVED") {
      const answer = window.prompt("How was it solved? (optional)") ?? undefined;
      note = answer?.trim() || undefined;
    }
    setBusy(incident.id);
    try {
      await update.mutateAsync({ incidentId: incident.id, status, note });
      toast.success(status === "RESOLVED" ? "Marked as solved." : "Marked as seen. The driver has been told.");
    } catch (error) {
      toast.error(describeError(error));
    } finally {
      setBusy(null);
    }
  }

  return (
    <ul className="mt-4 space-y-3">
      {incidents.map((incident) => (
        <li key={incident.id} className="rounded-lg border border-border p-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="font-semibold">
                {showTrip && incident.trip?.trip_ref ? (
                  <Link to={`/app/trips/${incident.trip_id}`} className="mr-2 font-mono text-sm text-primary hover:underline">
                    {incident.trip.trip_ref}
                  </Link>
                ) : null}
                {incidentLabel(incident.category)}
              </p>
              <p className="text-xs text-muted-foreground">
                {formatDateTime(incident.created_at)} · {incident.can_continue ? "Truck can continue" : "Truck has stopped"}
              </p>
            </div>
            <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${STATUS_STYLE[incident.status]}`}>
              {incident.status === "OPEN" ? "Open" : incident.status === "ACKNOWLEDGED" ? "Seen" : "Solved"}
            </span>
          </div>
          <p className="mt-2 whitespace-pre-line text-sm">{incident.description}</p>
          {incident.location_text || incident.latitude !== null ? (
            <p className="mt-2 flex items-center gap-1 text-xs text-muted-foreground">
              <MapPin className="h-3 w-3" aria-hidden />
              {incident.location_text ?? ""}
              {incident.latitude !== null && incident.longitude !== null ? (
                <a
                  className="ml-1 font-semibold text-primary underline-offset-2 hover:underline"
                  href={`https://www.google.com/maps?q=${incident.latitude},${incident.longitude}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  Open in maps
                </a>
              ) : null}
            </p>
          ) : null}
          {incident.update_note ? (
            <p className="mt-2 rounded-md bg-muted/60 p-2 text-sm text-muted-foreground">Update: {incident.update_note}</p>
          ) : null}
          {incident.status !== "RESOLVED" && (canAcknowledge || canResolve) ? (
            <div className="mt-3 flex flex-wrap gap-2">
              {canAcknowledge && incident.status === "OPEN" ? (
                <Button size="sm" variant="outline" disabled={busy === incident.id} onClick={() => void setStatus(incident, "ACKNOWLEDGED")}>
                  <Eye className="mr-1.5 h-3.5 w-3.5" aria-hidden />
                  Mark as seen
                </Button>
              ) : null}
              {canResolve ? (
                <Button size="sm" variant="outline" disabled={busy === incident.id} onClick={() => void setStatus(incident, "RESOLVED")}>
                  <CheckCircle2 className="mr-1.5 h-3.5 w-3.5" aria-hidden />
                  Problem solved
                </Button>
              ) : null}
            </div>
          ) : null}
        </li>
      ))}
    </ul>
  );
}
