import { useEffect, useState } from "react";
import { Loader2, Save, Truck } from "lucide-react";
import { Link } from "react-router-dom";
import { toast } from "sonner";

import { PageHeader } from "@/components/PageHeader";
import { QueryErrorState } from "@/components/QueryErrorState";
import { Seo } from "@/components/Seo";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useMyTruck, useRegisterTruck } from "@/hooks/use-transport";
import { describeError } from "@/lib/errors";
import { TRUCK_TYPES } from "@/lib/status";

/** The driver adds or updates the truck they drive. An administrator approves it before jobs show. */
export default function DriverTruck() {
  const { data: truck, isLoading, isError, error, refetch } = useMyTruck();
  const register = useRegisterTruck();

  const [registrationNo, setRegistrationNo] = useState("");
  const [truckType, setTruckType] = useState<string>("FLATBED");
  const [capacity, setCapacity] = useState("");
  const [makeModel, setMakeModel] = useState("");
  const [trailerInfo, setTrailerInfo] = useState("");

  useEffect(() => {
    if (!truck) return;
    setRegistrationNo(truck.registration_no);
    setTruckType(truck.truck_type);
    setCapacity(String(truck.capacity_tons));
    setMakeModel(truck.make_model ?? "");
    setTrailerInfo(truck.trailer_info ?? "");
  }, [truck]);

  const lockedByOwner = Boolean(truck && !truck.is_mine);

  async function save(event: React.FormEvent) {
    event.preventDefault();
    const tons = Number(capacity);
    if (registrationNo.trim().length < 4) {
      toast.error("Enter the truck registration number, e.g. GR 1234-24.");
      return;
    }
    if (!Number.isFinite(tons) || tons <= 0) {
      toast.error("Enter the capacity in tons.");
      return;
    }
    try {
      await register.mutateAsync({
        registrationNo: registrationNo.trim(),
        truckType,
        capacityTons: tons,
        makeModel: makeModel.trim() || undefined,
        trailerInfo: trailerInfo.trim() || undefined,
      });
      toast.success(
        truck ? "Truck details saved. An administrator will check the changes." : "Truck added. An administrator will approve it shortly.",
      );
    } catch (err) {
      toast.error(describeError(err));
    }
  }

  if (isError) {
    return (
      <div className="p-8">
        <QueryErrorState error={error} onRetry={() => void refetch()} subject="your truck" />
      </div>
    );
  }

  if (isLoading) {
    return (
      <div className="flex items-center gap-2 p-8 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" /> Loading your truck…
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-[720px] animate-fade space-y-6">
      <Seo title="My truck · PortBackhaul" description="Your truck details." path="/app/driver/truck" noIndex />
      <PageHeader
        eyebrow="Driver"
        title="My truck"
        subtitle="Clearing agents see these details when you send a price. Jobs only show for trucks that match."
        meta={truck ? <StatusBadge status={truck.verification_status} raw /> : null}
      />

      {truck && ["SUBMITTED", "PENDING", "UNDER_REVIEW"].includes(truck.verification_status) ? (
        <p className="rounded-md border border-status-pending/30 bg-status-pending-bg p-4 text-sm">
          Your truck is waiting for approval. You'll get a notification when it is approved.
        </p>
      ) : null}
      {truck?.verification_status === "REJECTED" ? (
        <p className="rounded-md border border-destructive/30 bg-destructive/10 p-4 text-sm">
          Your truck was not approved. Check your notifications for the reason, correct the details and save again.
        </p>
      ) : null}
      {lockedByOwner ? (
        <p className="rounded-md bg-muted p-4 text-sm text-muted-foreground">
          This truck is managed by its owner. Ask an administrator if any details are wrong.
        </p>
      ) : null}

      <form onSubmit={(e) => void save(e)} className="panel space-y-5 p-6">
        <div className="flex items-center gap-3">
          <span className="flex h-12 w-12 items-center justify-center rounded-lg bg-primary/10 text-primary">
            <Truck className="h-6 w-6" aria-hidden />
          </span>
          <h2 className="text-lg font-extrabold">{truck ? truck.registration_no : "Add your truck"}</h2>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <Label htmlFor="reg">Registration number</Label>
            <Input
              id="reg"
              className="mt-1 uppercase"
              value={registrationNo}
              onChange={(e) => setRegistrationNo(e.target.value)}
              placeholder="GR 1234-24"
              disabled={lockedByOwner}
              required
            />
          </div>
          <div>
            <Label>Truck type</Label>
            <Select value={truckType} onValueChange={setTruckType} disabled={lockedByOwner}>
              <SelectTrigger className="mt-1">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {TRUCK_TYPES.map((type) => (
                  <SelectItem key={type} value={type}>
                    {type.replace(/_/g, " ")}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label htmlFor="cap">Capacity (tons)</Label>
            <Input
              id="cap"
              type="number"
              inputMode="decimal"
              min={1}
              max={200}
              step="0.5"
              className="mt-1"
              value={capacity}
              onChange={(e) => setCapacity(e.target.value)}
              placeholder="30"
              disabled={lockedByOwner}
              required
            />
          </div>
          <div>
            <Label htmlFor="make">Make and model (optional)</Label>
            <Input
              id="make"
              className="mt-1"
              value={makeModel}
              onChange={(e) => setMakeModel(e.target.value)}
              placeholder="e.g. MAN TGS 33.400"
              disabled={lockedByOwner}
            />
          </div>
          <div className="sm:col-span-2">
            <Label htmlFor="trailer">Trailer details (optional)</Label>
            <Input
              id="trailer"
              className="mt-1"
              value={trailerInfo}
              onChange={(e) => setTrailerInfo(e.target.value)}
              placeholder="e.g. 40ft skeletal trailer, GT 5678-20"
              disabled={lockedByOwner}
            />
          </div>
        </div>

        <p className="text-sm text-muted-foreground">
          Upload your vehicle registration and roadworthy certificate under{" "}
          <Link to="/app/profile" className="font-semibold text-primary underline-offset-2 hover:underline">
            Profile & documents
          </Link>{" "}
          so the administrator can approve your truck.
        </p>

        <Button type="submit" size="lg" disabled={register.isPending || lockedByOwner}>
          {register.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Save className="mr-2 h-4 w-4" />}
          {truck ? "Save changes" : "Add truck"}
        </Button>
      </form>
    </div>
  );
}
