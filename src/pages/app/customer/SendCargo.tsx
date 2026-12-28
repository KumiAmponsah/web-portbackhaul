import { Info, Loader2, Send } from "lucide-react";
import { useState, type FormEvent } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { toast } from "sonner";

import { CargoTypeSelect, PlaceField } from "@/components/app/CargoFields";
import { LocationPicker, type PickedLocation } from "@/components/map/LocationPicker";
import { PageHeader } from "@/components/PageHeader";
import { Seo } from "@/components/Seo";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useShipment } from "@/hooks/use-shipments";
import { useBookTransport, useClearingAgentOptions, useSendCargoToAgent } from "@/hooks/use-transport";
import { describeError } from "@/lib/errors";

/**
 * Cargo owner: send goods to a clearing agent. The agent clears them and
 * requests the truck; the owner tracks everything from then on.
 */
export default function SendCargo() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const shipmentId = searchParams.get("shipment");
  const { data: existing, isLoading: loadingShipment } = useShipment(shipmentId ?? undefined);
  const agents = useClearingAgentOptions();
  const register = useBookTransport();
  const send = useSendCargoToAgent();
  const busy = register.isPending || send.isPending;

  const [agentId, setAgentId] = useState("");
  const [category, setCategory] = useState("GENERAL");
  const [description, setDescription] = useState("");
  const [weight, setWeight] = useState("");
  const [container, setContainer] = useState("");
  const [origin, setOrigin] = useState("");
  const [destination, setDestination] = useState("");
  const [pickedOrigin, setPickedOrigin] = useState<PickedLocation | null>(null);
  const [pickedDestination, setPickedDestination] = useState<PickedLocation | null>(null);
  const [pickerTarget, setPickerTarget] = useState<"origin" | "destination" | null>(null);
  const [pickupDate, setPickupDate] = useState("");
  const [notes, setNotes] = useState("");

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!agentId) {
      toast.error("Choose your clearing agent.");
      return;
    }
    if (!shipmentId && (!origin.trim() || !destination.trim())) {
      toast.error("Enter or pick both the pickup point and the destination.");
      return;
    }
    try {
      let target = shipmentId;
      if (target) {
        await send.mutateAsync({ shipmentId: target, agentId });
      } else {
        const result = await register.mutateAsync({
          // The agent chooses the truck later, so these two are not used.
          truckType: "FLATBED",
          capacity: 1,
          pickupAt: pickupDate ? new Date(`${pickupDate}T07:00:00`).toISOString() : new Date().toISOString(),
          origin: origin.trim(),
          destination: destination.trim(),
          cargoType: category,
          description: description.trim(),
          weightKg: weight ? Number(weight) : null,
          containerNumber: container.trim() || null,
          pickupLat: pickedOrigin?.lat ?? null,
          pickupLng: pickedOrigin?.lng ?? null,
          destinationLat: pickedDestination?.lat ?? null,
          destinationLng: pickedDestination?.lng ?? null,
          notes: notes.trim() || null,
          clearingAgentId: agentId,
        });
        target = result.shipment_id;
      }
      toast.success("Sent. Your clearing agent has been notified and will request the truck.");
      navigate(`/app/shipments/${target}`);
    } catch (error) {
      toast.error(describeError(error, "Could not send the cargo."));
    }
  }

  return (
    <div className="mx-auto w-full max-w-[760px] animate-fade space-y-6">
      <Seo title="Send cargo to my agent · PortBackhaul" description="Send your goods to your clearing agent." path="/app/owner/send-cargo" noIndex />
      <PageHeader
        eyebrow="Cargo owner"
        title="Send cargo to my clearing agent"
        subtitle="Your agent clears the goods and requests the truck. You track it from pickup to delivery."
      />

      <form onSubmit={(e) => void handleSubmit(e)} className="space-y-6">
        <section className="panel space-y-1.5 p-6">
          <Label htmlFor="agent">Clearing agent</Label>
          <Select value={agentId} onValueChange={setAgentId}>
            <SelectTrigger id="agent">
              <SelectValue placeholder={agents.isLoading ? "Loading agents…" : "Choose your clearing agent"} />
            </SelectTrigger>
            <SelectContent>
              {(agents.data ?? []).map((a) => (
                <SelectItem key={a.profile_id} value={a.profile_id}>
                  {a.company_name}
                  {a.office_location ? ` · ${a.office_location}` : ""}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {agents.isError ? <p className="text-xs text-destructive">{describeError(agents.error)}</p> : null}
          {agents.data?.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              No approved clearing agents yet. Ask your agent to register, then come back here.
            </p>
          ) : null}
        </section>

        <section className="panel p-6">
          <h2 className="text-lg font-bold">The goods</h2>
          {shipmentId ? (
            <p className="mt-3 text-sm">
              {loadingShipment ? (
                "Loading cargo…"
              ) : existing ? (
                <>
                  <span className="font-mono font-bold">{existing.cargo_ref}</span> · {existing.description} ·{" "}
                  {existing.pickup_location_text} → {existing.destination_city}
                </>
              ) : (
                <span className="text-destructive">This cargo could not be found.</span>
              )}
            </p>
          ) : (
            <div className="mt-4 space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor="description">What are you moving?</Label>
                <Input
                  id="description"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="e.g. 1 × 40ft container of rice, 26 tons"
                  required
                />
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <CargoTypeSelect value={category} onChange={setCategory} />
                <div className="space-y-1.5">
                  <Label htmlFor="weight">Weight (kg, optional)</Label>
                  <Input id="weight" type="number" min={0} value={weight} onChange={(e) => setWeight(e.target.value)} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="container">Container number (optional)</Label>
                  <Input id="container" className="uppercase" value={container} onChange={(e) => setContainer(e.target.value)} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="pickup-date">Expected pickup date (optional)</Label>
                  <Input id="pickup-date" type="date" value={pickupDate} onChange={(e) => setPickupDate(e.target.value)} />
                </div>
              </div>
              <PlaceField
                id="origin"
                label="Pickup point"
                value={origin}
                onChange={(v) => {
                  setOrigin(v);
                  setPickedOrigin(null);
                }}
                picked={Boolean(pickedOrigin)}
                onPick={() => setPickerTarget("origin")}
                placeholder="e.g. Tema Port, Terminal 3"
              />
              <PlaceField
                id="destination"
                label="Destination"
                value={destination}
                onChange={(v) => {
                  setDestination(v);
                  setPickedDestination(null);
                }}
                picked={Boolean(pickedDestination)}
                onPick={() => setPickerTarget("destination")}
                placeholder="e.g. Kumasi, Adum warehouse"
              />
              <div className="space-y-1.5">
                <Label htmlFor="notes">Notes for your agent (optional)</Label>
                <Textarea id="notes" rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} />
              </div>
            </div>
          )}
        </section>

        <div className="flex items-start gap-2.5 rounded-lg border border-status-progress/25 bg-status-progress-bg p-4">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-status-progress" aria-hidden />
          <p className="text-sm leading-relaxed text-status-progress">
            If your agent already registered this cargo, you don't need this page. Ask them to share tracking with your email
            address, and the cargo shows on your home page.
          </p>
        </div>

        <div className="flex justify-end">
          <Button type="submit" size="lg" disabled={busy || (Boolean(shipmentId) && !existing)}>
            {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Send className="mr-2 h-4 w-4" />}
            Send to clearing agent
          </Button>
        </div>
      </form>

      <LocationPicker
        open={pickerTarget !== null}
        onOpenChange={(open) => {
          if (!open) setPickerTarget(null);
        }}
        title={pickerTarget === "destination" ? "Pick destination" : "Pick pickup point"}
        initial={pickerTarget === "origin" ? pickedOrigin : pickerTarget === "destination" ? pickedDestination : null}
        onConfirm={(location) => {
          const name = location.placeName || location.name;
          if (pickerTarget === "origin") {
            setPickedOrigin(location);
            setOrigin(name);
          } else {
            setPickedDestination(location);
            setDestination(name);
          }
          setPickerTarget(null);
        }}
      />
    </div>
  );
}
