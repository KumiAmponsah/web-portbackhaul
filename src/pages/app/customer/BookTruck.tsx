import { CheckCircle2, Info, Loader2, MapPin, Send, Truck } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { toast } from "sonner";

import { LocationPicker, type PickedLocation } from "@/components/map/LocationPicker";
import { RoutePreviewMap } from "@/components/map/RoutePreviewMap";
import { PageHeader } from "@/components/PageHeader";
import { Seo } from "@/components/Seo";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/hooks/use-auth";
import { useMatchedTrucks } from "@/hooks/use-assignments";
import { useRoute } from "@/hooks/use-route";
import { useShipment } from "@/hooks/use-shipments";
import { useBookTransport, useClearingAgentOptions } from "@/hooks/use-transport";
import { describeError } from "@/lib/errors";
import { customerBase } from "@/lib/roles";
import { TRUCK_TYPES } from "@/lib/status";
import { cn } from "@/lib/utils";

const CARGO_CATEGORIES = [
  { value: "GENERAL", label: "General cargo" },
  { value: "CONTAINERISED", label: "Containerised goods" },
  { value: "BULK", label: "Bulk cargo (cement, grain, etc.)" },
  { value: "REFRIGERATED", label: "Refrigerated goods" },
  { value: "HAZARDOUS", label: "Hazardous materials" },
  { value: "LIQUID", label: "Liquid cargo (fuel, water, etc.)" },
  { value: "VEHICLE", label: "Vehicles" },
] as const;

/**
 * Book a truck. Used by cargo owners and clearing agents.
 * There is no price here: drivers send their own prices and the customer picks one.
 */
export default function BookTruck() {
  const { profile } = useAuth();
  const isOwner = profile?.role === "CARGO_OWNER";
  const base = customerBase(profile?.role);
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const shipmentId = searchParams.get("shipment");
  const { data: existing, isLoading: loadingShipment } = useShipment(shipmentId ?? undefined);

  const book = useBookTransport();

  // Owners can hand the cargo to a clearing agent, who books the truck after clearance.
  const [handling, setHandling] = useState<"self" | "agent">("self");
  const [agentId, setAgentId] = useState<string>("");
  const agents = useClearingAgentOptions(isOwner && !shipmentId);

  const [category, setCategory] = useState<string>(searchParams.get("category") ?? "GENERAL");
  const [description, setDescription] = useState("");
  const [weight, setWeight] = useState("");
  const [container, setContainer] = useState("");
  const [consigneeName, setConsigneeName] = useState("");
  const [consigneeContact, setConsigneeContact] = useState("");

  const [truckType, setTruckType] = useState<string>("FLATBED");
  const [capacity, setCapacity] = useState("20");
  const [origin, setOrigin] = useState("");
  const [destination, setDestination] = useState("");
  const [pickedOrigin, setPickedOrigin] = useState<PickedLocation | null>(null);
  const [pickedDestination, setPickedDestination] = useState<PickedLocation | null>(null);
  const [pickerTarget, setPickerTarget] = useState<"origin" | "destination" | null>(null);
  const [pickupDate, setPickupDate] = useState("");
  const [pickupTime, setPickupTime] = useState("07:00");
  const [notes, setNotes] = useState("");
  const [preferredTruck, setPreferredTruck] = useState<string | null>(null);

  useEffect(() => {
    if (!existing) return;
    setOrigin((v) => v || existing.pickup_location_text || "");
    setDestination((v) => v || existing.destination_city || "");
    setCategory(existing.cargo_type || "GENERAL");
    if (existing.expected_pickup_date) setPickupDate((v) => v || existing.expected_pickup_date!.slice(0, 10));
    if (existing.weight_kg) setCapacity((v) => (v === "20" ? String(Math.max(1, Math.ceil(existing.weight_kg! / 1000))) : v));
  }, [existing]);

  const capacityNumber = Number(capacity) || 0;
  const handOff = isOwner && !shipmentId && handling === "agent";

  const matches = useMatchedTrucks({
    truckType,
    capacity: capacityNumber,
    lat: pickedOrigin?.lat,
    lng: pickedOrigin?.lng,
    enabled: capacityNumber > 0 && !handOff,
  });

  const { data: route, isFetching: routing } = useRoute(
    pickedOrigin ? { lat: pickedOrigin.lat, lng: pickedOrigin.lng } : null,
    pickedDestination ? { lat: pickedDestination.lat, lng: pickedDestination.lng } : null,
  );

  function handlePickerConfirm(location: PickedLocation) {
    if (pickerTarget === "origin") {
      setPickedOrigin(location);
      setOrigin(location.placeName || location.name);
    } else if (pickerTarget === "destination") {
      setPickedDestination(location);
      setDestination(location.placeName || location.name);
    }
    setPickerTarget(null);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!shipmentId && !description.trim()) {
      toast.error("Describe the goods, e.g. 40ft container of rice.");
      return;
    }
    if (!origin.trim() || !destination.trim()) {
      toast.error("Enter or pick both the pickup point and the destination.");
      return;
    }
    if (handOff && !agentId) {
      toast.error("Choose the clearing agent who will handle this cargo.");
      return;
    }
    if (!handOff && !pickupDate) {
      toast.error("Choose a pickup date.");
      return;
    }
    if (!handOff && capacityNumber <= 0) {
      toast.error("Enter the truck capacity in tons.");
      return;
    }

    const pickupAt = pickupDate ? new Date(`${pickupDate}T${pickupTime || "07:00"}:00`).toISOString() : null;
    try {
      const result = await book.mutateAsync({
        shipmentId,
        truckType,
        capacity: capacityNumber > 0 ? capacityNumber : 1,
        pickupAt: pickupAt ?? new Date().toISOString(),
        origin: origin.trim(),
        destination: destination.trim(),
        cargoType: category,
        description: description.trim() || undefined,
        weightKg: weight ? Number(weight) : null,
        containerNumber: container.trim() || null,
        consigneeName: consigneeName.trim() || null,
        consigneeContact: consigneeContact.trim() || null,
        pickupLat: pickedOrigin?.lat ?? null,
        pickupLng: pickedOrigin?.lng ?? null,
        destinationLat: pickedDestination?.lat ?? null,
        destinationLng: pickedDestination?.lng ?? null,
        notes: notes.trim() || null,
        truckId: handOff ? null : preferredTruck,
        clearingAgentId: handOff ? agentId : null,
      });
      if (!result.assignment_id) {
        toast.success("Cargo sent to your clearing agent. They will book the truck after clearance.");
        navigate(`/app/shipments/${result.shipment_id}`);
      } else {
        toast.success(
          preferredTruck
            ? "Request sent to the driver you chose. You'll be notified when they send their price."
            : "Request sent. Matching drivers will send their prices.",
        );
        navigate(`${base}/requests`);
      }
    } catch (error) {
      toast.error(describeError(error, "Could not send the truck request."));
    }
  }

  return (
    <div className="mx-auto w-full max-w-[1400px] animate-fade space-y-7">
      <Seo title="Book a truck · PortBackhaul" description="Book a verified truck for your cargo." path={`${base}/book`} noIndex />

      <PageHeader
        eyebrow={isOwner ? "Cargo owner" : "Clearing agent"}
        title={existing ? `Book a truck for ${existing.cargo_ref}` : "Book a truck"}
        subtitle="Tell us about the goods and the route. Verified drivers send their prices, and you choose one."
      />

      <form onSubmit={(e) => void handleSubmit(e)} className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div className="space-y-6">
          {isOwner && !shipmentId ? (
            <section className="panel p-6">
              <h2 className="text-lg font-bold">Who arranges the truck?</h2>
              <RadioGroup value={handling} onValueChange={(v) => setHandling(v as "self" | "agent")} className="mt-4 space-y-2">
                <label className="flex cursor-pointer items-start gap-3 rounded-md border border-border p-3">
                  <RadioGroupItem value="self" className="mt-1" />
                  <span>
                    <span className="font-semibold">I'll book the truck myself</span>
                    <span className="block text-sm text-muted-foreground">The goods are cleared, or I don't need an agent.</span>
                  </span>
                </label>
                <label className="flex cursor-pointer items-start gap-3 rounded-md border border-border p-3">
                  <RadioGroupItem value="agent" className="mt-1" />
                  <span>
                    <span className="font-semibold">My clearing agent clears the goods first</span>
                    <span className="block text-sm text-muted-foreground">
                      The agent sees this cargo, handles clearance and books the truck. You can follow everything here.
                    </span>
                  </span>
                </label>
              </RadioGroup>
              {handling === "agent" ? (
                <div className="mt-4 space-y-1.5">
                  <Label>Clearing agent</Label>
                  <Select value={agentId} onValueChange={setAgentId}>
                    <SelectTrigger>
                      <SelectValue placeholder={agents.isLoading ? "Loading agents…" : "Choose a clearing agent"} />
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
                  {agents.data && agents.data.length === 0 ? (
                    <p className="text-xs text-muted-foreground">No approved clearing agents yet. Book the truck yourself for now.</p>
                  ) : null}
                </div>
              ) : null}
            </section>
          ) : null}

          <section className="panel p-6">
            <h2 className="text-lg font-bold">The goods</h2>
            {shipmentId ? (
              loadingShipment ? (
                <p className="mt-4 flex items-center gap-2 text-sm text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin" /> Loading cargo…
                </p>
              ) : existing ? (
                <p className="mt-3 text-sm">
                  <span className="font-mono font-bold">{existing.cargo_ref}</span> · {existing.description}
                </p>
              ) : (
                <p className="mt-3 text-sm text-destructive">This cargo could not be found.</p>
              )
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
                  <div className="space-y-1.5">
                    <Label>Cargo type</Label>
                    <Select value={category} onValueChange={setCategory}>
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {CARGO_CATEGORIES.map((c) => (
                          <SelectItem key={c.value} value={c.value}>
                            {c.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="weight">Weight (kg, optional)</Label>
                    <Input id="weight" type="number" min={0} value={weight} onChange={(e) => setWeight(e.target.value)} />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="container">Container number (optional)</Label>
                    <Input id="container" className="uppercase" value={container} onChange={(e) => setContainer(e.target.value)} />
                  </div>
                  {!isOwner ? (
                    <>
                      <div className="space-y-1.5">
                        <Label htmlFor="consignee">Consignee name (optional)</Label>
                        <Input id="consignee" value={consigneeName} onChange={(e) => setConsigneeName(e.target.value)} />
                      </div>
                      <div className="space-y-1.5 sm:col-span-2">
                        <Label htmlFor="consignee-contact">Consignee phone (optional)</Label>
                        <Input
                          id="consignee-contact"
                          inputMode="tel"
                          value={consigneeContact}
                          onChange={(e) => setConsigneeContact(e.target.value)}
                        />
                      </div>
                    </>
                  ) : null}
                </div>
              </div>
            )}
          </section>

          <section className="panel p-6">
            <h2 className="text-lg font-bold">Route and truck</h2>
            <div className="mt-4 space-y-4">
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
              {pickedOrigin || pickedDestination ? (
                <RoutePreviewMap
                  origin={pickedOrigin ? { lat: pickedOrigin.lat, lng: pickedOrigin.lng } : null}
                  destination={pickedDestination ? { lat: pickedDestination.lat, lng: pickedDestination.lng } : null}
                  route={route ?? null}
                  loading={routing}
                  height={260}
                />
              ) : null}

              {!handOff ? (
                <>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <Label>Truck type</Label>
                      <Select value={truckType} onValueChange={setTruckType}>
                        <SelectTrigger>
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
                    <div className="space-y-1.5">
                      <Label htmlFor="capacity">Capacity needed (tons)</Label>
                      <Input
                        id="capacity"
                        type="number"
                        min={1}
                        step="0.5"
                        value={capacity}
                        onChange={(e) => setCapacity(e.target.value)}
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="pickup-date">Pickup date</Label>
                      <Input id="pickup-date" type="date" value={pickupDate} onChange={(e) => setPickupDate(e.target.value)} />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="pickup-time">Pickup time</Label>
                      <Input id="pickup-time" type="time" value={pickupTime} onChange={(e) => setPickupTime(e.target.value)} />
                    </div>
                  </div>
                </>
              ) : null}

              <div className="space-y-1.5">
                <Label htmlFor="notes">Notes for the driver (optional)</Label>
                <Textarea
                  id="notes"
                  rows={3}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="e.g. Needs tarpaulin cover. Gate pass ready from 6am."
                />
              </div>
            </div>
          </section>
        </div>

        <div className="space-y-6">
          {!handOff ? (
            <section className="panel p-6">
              <h2 className="text-lg font-bold">Choose a driver (optional)</h2>
              <p className="mt-1.5 text-sm text-muted-foreground">
                Leave this empty to let every matching driver send a price. Or pick one truck to ask only that driver.
              </p>
              <div className="mt-4 space-y-3">
                {matches.isLoading ? (
                  <p className="flex items-center gap-2 text-sm text-muted-foreground">
                    <Loader2 className="h-4 w-4 animate-spin" /> Finding trucks…
                  </p>
                ) : matches.isError || (matches.data ?? []).length === 0 ? (
                  <p className="rounded-lg border border-dashed border-border p-5 text-center text-sm text-muted-foreground">
                    No trucks to choose from right now. Your request still goes to every matching driver.
                  </p>
                ) : (
                  (matches.data ?? []).map((m) => {
                    const selected = preferredTruck === m.truck_id;
                    return (
                      <button
                        key={m.truck_id}
                        type="button"
                        aria-pressed={selected}
                        onClick={() => setPreferredTruck(selected ? null : m.truck_id)}
                        className={cn(
                          "flex w-full items-center gap-3 rounded-lg border p-4 text-left transition-all",
                          selected ? "border-primary bg-primary/5 ring-1 ring-primary" : "border-border hover:border-primary/40",
                        )}
                      >
                        <Truck className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden />
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center gap-2 font-mono font-bold">
                            {m.registration_no}
                            {selected ? <CheckCircle2 className="h-4 w-4 text-primary" aria-hidden /> : null}
                          </span>
                          <span className="block text-sm text-muted-foreground">
                            {m.capacity_tons}T {m.truck_type.replace(/_/g, " ").toLowerCase()}
                            {m.driver_name ? ` · ${m.driver_name}` : ""}
                          </span>
                        </span>
                        <span className="shrink-0 text-sm text-muted-foreground">
                          <MapPin className="mr-1 inline h-3.5 w-3.5" aria-hidden />
                          {m.distance_km !== null ? `${m.distance_km} km` : "—"}
                        </span>
                      </button>
                    );
                  })
                )}
              </div>
            </section>
          ) : null}

          <div className="flex items-start gap-2.5 rounded-lg border border-status-progress/25 bg-status-progress-bg p-4">
            <Info className="mt-0.5 h-4 w-4 shrink-0 text-status-progress" aria-hidden />
            <p className="text-sm leading-relaxed text-status-progress">
              {handOff
                ? "Your clearing agent is notified. After clearance they request the truck, and you can see the prices and the trip."
                : "Drivers set the transport price. You'll see each price with the driver's truck and trip record, then accept one and pay by mobile money. The driver's phone number is shown once you accept."}
            </p>
          </div>

          <div className="flex flex-col gap-3 sm:flex-row sm:justify-end">
            <Button type="button" variant="outline" asChild>
              <Link to={`${base}/requests`}>My requests</Link>
            </Button>
            <Button type="submit" size="lg" disabled={book.isPending || (Boolean(shipmentId) && !existing)}>
              {book.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Send className="mr-2 h-4 w-4" />}
              {handOff ? "Send to clearing agent" : "Send truck request"}
            </Button>
          </div>
        </div>
      </form>

      <LocationPicker
        open={pickerTarget !== null}
        onOpenChange={(open) => {
          if (!open) setPickerTarget(null);
        }}
        title={pickerTarget === "destination" ? "Pick destination" : "Pick pickup point"}
        initial={pickerTarget === "origin" ? pickedOrigin : pickerTarget === "destination" ? pickedDestination : null}
        onConfirm={handlePickerConfirm}
      />
    </div>
  );
}

function PlaceField({
  id,
  label,
  value,
  onChange,
  picked,
  onPick,
  placeholder,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  picked: boolean;
  onPick: () => void;
  placeholder: string;
}) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <div className="flex gap-2">
        <Input id={id} value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} />
        <Button type="button" variant="outline" onClick={onPick} className="shrink-0">
          <MapPin className={cn("mr-1.5 h-4 w-4", picked ? "text-emerald-600" : "")} aria-hidden />
          {picked ? "On map" : "Pick on map"}
        </Button>
      </div>
    </div>
  );
}
