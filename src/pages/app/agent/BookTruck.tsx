import { CheckCircle2, Info, Loader2, MapPin, Send, Truck } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { toast } from "sonner";

import { CargoTypeSelect, PlaceField } from "@/components/app/CargoFields";
import { ConsigneeContactFields, consigneeNeeds, isEmail, isPhone, TellConsigneeNotice } from "@/components/app/Consignee";
import { PaymentTermsFields } from "@/components/app/PaymentTerms";
import { LocationPicker, type PickedLocation } from "@/components/map/LocationPicker";
import { RoutePreviewMap } from "@/components/map/RoutePreviewMap";
import { PageHeader } from "@/components/PageHeader";
import { Seo } from "@/components/Seo";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useMatchedTrucks } from "@/hooks/use-assignments";
import { useRoute } from "@/hooks/use-route";
import { useShipment } from "@/hooks/use-shipments";
import { useBookTransport, useSaveConsignee, useShipmentTerms } from "@/hooks/use-transport";
import { describeError } from "@/lib/errors";
import type { Payer, PaymentMethod } from "@/lib/payment";
import { TRUCK_TYPES } from "@/lib/status";
import { cn } from "@/lib/utils";

/**
 * Request a truck. Clearing agents only. There is no price here: drivers send
 * their own prices and the agent picks one. The agent also names the one payer
 * and can share tracking with the cargo owner.
 */
export default function BookTruck() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const shipmentId = searchParams.get("shipment");
  const { data: existing, isLoading: loadingShipment } = useShipment(shipmentId ?? undefined);

  const book = useBookTransport();
  const saveConsignee = useSaveConsignee();

  const { data: terms, isLoading: loadingTerms } = useShipmentTerms(shipmentId);
  const [payer, setPayer] = useState<Payer | null>(null);
  const [method, setMethod] = useState<PaymentMethod | null>(null);
  const [ownerEmail, setOwnerEmail] = useState("");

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
    setConsigneeName((v) => v || existing.consignee_name || "");
    setConsigneeContact((v) => v || existing.consignee_contact || "");
    if (existing.expected_pickup_date) setPickupDate((v) => v || existing.expected_pickup_date!.slice(0, 10));
    if (existing.weight_kg) setCapacity((v) => (v === "20" ? String(Math.max(1, Math.ceil(existing.weight_kg! / 1000))) : v));
  }, [existing]);

  useEffect(() => {
    setPayer((v) => v ?? terms?.payer ?? null);
    setMethod((v) => v ?? terms?.payment_method ?? null);
  }, [terms?.payer, terms?.payment_method]);

  const capacityNumber = Number(capacity) || 0;
  const ownerState = terms?.owner_state ?? "NONE";
  const needs = consigneeNeeds(payer, method, ownerState);

  const matches = useMatchedTrucks({
    truckType,
    capacity: capacityNumber,
    lat: pickedOrigin?.lat,
    lng: pickedOrigin?.lng,
    enabled: capacityNumber > 0,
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
    if (!pickupDate) {
      toast.error("Choose a pickup date.");
      return;
    }
    if (capacityNumber <= 0) {
      toast.error("Enter the truck capacity in tons.");
      return;
    }
    if (!payer || !method) {
      toast.error("Choose who pays, and whether it is mobile money or cash.");
      return;
    }
    if (needs.email && !isEmail(ownerEmail)) {
      toast.error("Enter the consignee's email. They need it to pay by mobile money.");
      return;
    }
    if (needs.contact && (!consigneeName.trim() || !isPhone(consigneeContact))) {
      toast.error("Enter the consignee's name and a valid phone number. They are paying in cash.");
      return;
    }

    const pickupAt = new Date(`${pickupDate}T${pickupTime || "07:00"}:00`).toISOString();
    try {
      // New cargo is saved with these details. Cargo already in the system needs them added first.
      if (
        shipmentId &&
        needs.contact &&
        (consigneeName.trim() !== existing?.consignee_name || consigneeContact.trim() !== existing?.consignee_contact)
      ) {
        await saveConsignee.mutateAsync({ shipmentId, name: consigneeName.trim(), phone: consigneeContact.trim() });
      }
      await book.mutateAsync({
        shipmentId,
        truckType,
        capacity: capacityNumber,
        pickupAt,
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
        truckId: preferredTruck,
        payer,
        paymentMethod: method,
        ownerEmail: ownerState === "NONE" ? ownerEmail.trim() || null : null,
      });
      toast.success(
        preferredTruck
          ? "Request sent to the driver you chose. You'll be notified when they send their price."
          : "Request sent. Matching drivers will send their prices.",
      );
      navigate("/app/agent/requests");
    } catch (error) {
      toast.error(describeError(error, "Could not send the truck request."));
    }
  }

  return (
    <div className="mx-auto w-full max-w-[1400px] animate-fade space-y-7">
      <Seo title="Request a truck · PortBackhaul" description="Request a verified truck for cargo you are clearing." path="/app/agent/book" noIndex />

      <PageHeader
        eyebrow="Clearing agent"
        title={existing ? `Request a truck for ${existing.cargo_ref}` : "Request a truck"}
        subtitle="Describe the goods and the route, say who pays, and add the consignee."
      />

      <form onSubmit={(e) => void handleSubmit(e)} className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div className="space-y-6">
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
                  <CargoTypeSelect value={category} onChange={setCategory} />
                  <div className="space-y-1.5">
                    <Label htmlFor="weight">Weight (kg, optional)</Label>
                    <Input id="weight" type="number" min={0} value={weight} onChange={(e) => setWeight(e.target.value)} />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="container">Container number (optional)</Label>
                    <Input id="container" className="uppercase" value={container} onChange={(e) => setContainer(e.target.value)} />
                  </div>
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
          <section className="panel p-6">
            <h2 className="text-lg font-bold">Payment</h2>
            <p className="mb-4 mt-1.5 text-sm text-muted-foreground">
              One person pays the driver's price, never both. Drivers see this before they send a price.
            </p>
            <PaymentTermsFields payer={payer} method={method} onPayer={setPayer} onMethod={setMethod} />
          </section>

          <section className="panel p-6">
            <h2 className="text-lg font-bold">Consignee (cargo owner)</h2>
            <p className="mt-1.5 text-sm text-muted-foreground">
              {ownerState === "LINKED"
                ? `Already linked to ${terms?.owner_name ?? terms?.owner_email ?? "the cargo owner"}. They see the goods, the driver and the live map.`
                : "The person receiving the goods. With their email, they can see the goods, the driver, the truck and the live map, just as you do."}
            </p>
            {ownerState !== "LINKED" ? (
              <div className="mt-4 space-y-4">
                {!shipmentId || needs.contact ? (
                  <ConsigneeContactFields
                    idPrefix="consignee"
                    name={consigneeName}
                    phone={consigneeContact}
                    onName={setConsigneeName}
                    onPhone={setConsigneeContact}
                    required={needs.contact}
                  />
                ) : null}
                {ownerState === "INVITED" ? (
                  <p className="break-words text-sm text-muted-foreground">Email: {terms?.owner_email}. Waiting for their account.</p>
                ) : (
                  <div className="space-y-1.5">
                    <Label htmlFor="owner-email">Consignee email{needs.email ? "" : " (optional)"}</Label>
                    <Input
                      id="owner-email"
                      type="email"
                      value={ownerEmail}
                      onChange={(e) => setOwnerEmail(e.target.value)}
                      placeholder="owner@example.com"
                      required={needs.email}
                    />
                  </div>
                )}
                {payer === "OWNER" && method === "MOMO" ? (
                  <p className="text-xs text-status-pending">
                    The consignee needs their own approved account with this email to pay by mobile money. You can accept a price
                    once it is approved.
                  </p>
                ) : null}
                {needs.contact ? <TellConsigneeNotice name={consigneeName.trim()} /> : null}
              </div>
            ) : null}
          </section>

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

          <div className="flex items-start gap-2.5 rounded-lg border border-status-progress/25 bg-status-progress-bg p-4">
            <Info className="mt-0.5 h-4 w-4 shrink-0 text-status-progress" aria-hidden />
            <p className="text-sm leading-relaxed text-status-progress">
              Drivers set the transport price. You see each price with the driver's truck and trip record, then accept one. The
              driver's phone number is shown to you and the cargo owner once you accept.
            </p>
          </div>

          <div className="flex flex-col gap-3 sm:flex-row sm:justify-end">
            <Button type="button" variant="outline" asChild>
              <Link to="/app/agent/requests">My requests</Link>
            </Button>
            <Button type="submit" size="lg" disabled={book.isPending || saveConsignee.isPending || loadingTerms || (Boolean(shipmentId) && !existing)}>
              {book.isPending || saveConsignee.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Send className="mr-2 h-4 w-4" />}
              Send truck request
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
