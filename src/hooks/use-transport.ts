import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";

import { useAuth } from "@/hooks/use-auth";
import { supabase } from "@/integrations/supabase/client";
import { callRpc } from "@/integrations/supabase/rpc";
import { describeError } from "@/lib/errors";
import type { Payer, PaymentMethod } from "@/lib/payment";

/* ------------------------------------------------------------------ */
/*  Requesting a truck (clearing agent), sending cargo (cargo owner)   */
/* ------------------------------------------------------------------ */

export interface BookTransportInput {
  truckType: string;
  capacity: number;
  pickupAt: string;
  origin: string;
  destination: string;
  shipmentId?: string | null;
  cargoType?: string;
  description?: string;
  weightKg?: number | null;
  containerNumber?: string | null;
  consigneeName?: string | null;
  consigneeContact?: string | null;
  pickupLat?: number | null;
  pickupLng?: number | null;
  destinationLat?: number | null;
  destinationLng?: number | null;
  notes?: string | null;
  truckId?: string | null;
  clearingAgentId?: string | null;
  payer?: Payer | null;
  paymentMethod?: PaymentMethod | null;
  ownerEmail?: string | null;
}

function refreshTransport(queryClient: QueryClient) {
  for (const key of [
    "shipments", "shipment", "assignments", "my-assignments", "transport-quotes", "driver-jobs", "trips", "trip",
    "trip-history", "trip-people", "trip-payment", "payments", "shipment-terms",
  ]) {
    void queryClient.invalidateQueries({ queryKey: [key] });
  }
}

export function useBookTransport() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: BookTransportInput) =>
      callRpc<{ shipment_id: string; assignment_id: string | null }>("book_transport", {
        p_truck_type: input.truckType,
        p_capacity: input.capacity,
        p_pickup_at: input.pickupAt,
        p_origin: input.origin,
        p_destination: input.destination,
        p_shipment_id: input.shipmentId ?? null,
        p_cargo_type: input.cargoType ?? "GENERAL",
        p_description: input.description ?? null,
        p_weight_kg: input.weightKg ?? null,
        p_container_number: input.containerNumber ?? null,
        p_consignee_name: input.consigneeName ?? null,
        p_consignee_contact: input.consigneeContact ?? null,
        p_pickup_lat: input.pickupLat ?? null,
        p_pickup_lng: input.pickupLng ?? null,
        p_destination_lat: input.destinationLat ?? null,
        p_destination_lng: input.destinationLng ?? null,
        p_notes: input.notes ?? null,
        p_truck_id: input.truckId ?? null,
        p_clearing_agent_id: input.clearingAgentId ?? null,
        p_payer: input.payer ?? null,
        p_payment_method: input.paymentMethod ?? null,
        p_owner_email: input.ownerEmail ?? null,
      }),
    onSuccess: () => refreshTransport(queryClient),
  });
}

/** A truck request plus its cargo and, once a price is accepted, its trip. */
export interface CustomerRequest {
  id: string;
  shipment_id: string;
  requested_by: string;
  truck_type: string;
  required_capacity_tons: number;
  pickup_at: string | null;
  route_origin: string | null;
  route_destination: string | null;
  requirements_notes: string | null;
  offered_fee_ghs: number | null;
  status: string;
  created_at: string;
  shipment: {
    id: string;
    cargo_ref: string | null;
    description: string | null;
    weight_kg: number | null;
    consignee_name: string | null;
    consignee_contact: string | null;
  } | null;
  trip: { id: string; trip_ref: string; status: string } | null;
}

/** Every truck request on cargo the signed-in owner or agent is part of (RLS decides). */
export function useCustomerRequests() {
  const { user } = useAuth();
  return useQuery({
    queryKey: ["assignments", "customer", user?.id],
    enabled: Boolean(user?.id),
    refetchInterval: 20_000,
    refetchOnWindowFocus: true,
    queryFn: async (): Promise<CustomerRequest[]> => {
      const { data: rows, error } = await supabase
        .from("shipment_assignments")
        .select(
          "id, shipment_id, requested_by, truck_type, required_capacity_tons, pickup_at, route_origin, route_destination, requirements_notes, offered_fee_ghs, status, created_at",
        )
        .order("created_at", { ascending: false })
        .limit(200);
      if (error) throw new Error(describeError(error));
      const list = rows ?? [];
      const shipmentIds = Array.from(new Set(list.map((r) => r.shipment_id)));
      const ids = list.map((r) => r.id);
      const [shipments, trips] = await Promise.all([
        shipmentIds.length
          ? supabase.from("cargo_shipments")
              .select("id, cargo_ref, description, weight_kg, consignee_name, consignee_contact")
              .in("id", shipmentIds)
          : Promise.resolve({ data: [], error: null }),
        ids.length
          ? supabase.from("trip_assignments").select("id, trip_ref, status, assignment_id").in("assignment_id", ids)
          : Promise.resolve({ data: [], error: null }),
      ]);
      const shipmentById = new Map((shipments.data ?? []).map((s) => [s.id, s]));
      const tripByAssignment = new Map(
        ((trips.data ?? []) as { id: string; trip_ref: string; status: string; assignment_id: string | null }[]).map((t) => [
          t.assignment_id,
          t,
        ]),
      );
      return list.map((r) => {
        const trip = tripByAssignment.get(r.id);
        return {
          ...r,
          shipment: shipmentById.get(r.shipment_id) ?? null,
          trip: trip ? { id: trip.id, trip_ref: trip.trip_ref, status: trip.status } : null,
        } as CustomerRequest;
      });
    },
  });
}

export function useCancelTransportRequest() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (assignmentId: string) => callRpc<void>("cancel_transport_request", { p_assignment_id: assignmentId }),
    onSuccess: () => refreshTransport(queryClient),
  });
}

export interface ClearingAgentOption {
  profile_id: string;
  company_name: string;
  office_location: string | null;
}

export function useClearingAgentOptions() {
  return useQuery({
    queryKey: ["clearing-agent-options"],
    staleTime: 5 * 60_000,
    queryFn: () => callRpc<ClearingAgentOption[]>("list_clearing_agents"),
  });
}

/* ------------------------------------------------------------------ */
/*  Who tracks the cargo and who pays                                  */
/* ------------------------------------------------------------------ */

export interface ShipmentTerms {
  payer: Payer | null;
  payment_method: PaymentMethod | null;
  /** INVITED: the owner has no approved account yet. It links by itself when they do. */
  owner_state: "NONE" | "INVITED" | "LINKED";
  owner_email: string | null;
  owner_name: string | null;
  owner_phone: string | null;
  agent_name: string | null;
  agent_phone: string | null;
  owner_can_change: boolean;
}

export function useShipmentTerms(shipmentId: string | null | undefined) {
  return useQuery({
    queryKey: ["shipment-terms", shipmentId],
    enabled: Boolean(shipmentId),
    refetchOnWindowFocus: true,
    queryFn: () => callRpc<ShipmentTerms | null>("shipment_terms", { p_shipment_id: shipmentId }),
  });
}

export function useSetPaymentTerms() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ shipmentId, payer, method }: { shipmentId: string; payer: Payer; method: PaymentMethod }) =>
      callRpc<void>("set_payment_terms", { p_shipment_id: shipmentId, p_payer: payer, p_method: method }),
    onSuccess: () => refreshTransport(queryClient),
  });
}

/** Adds the consignee's name and phone to cargo that was saved without them. */
export function useSaveConsignee() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ shipmentId, name, phone }: { shipmentId: string; name: string; phone: string }) =>
      callRpc<void>("save_consignee", { p_shipment_id: shipmentId, p_name: name, p_phone: phone }),
    onSuccess: () => refreshTransport(queryClient),
  });
}

export function useShareTracking() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ shipmentId, email }: { shipmentId: string; email: string }) =>
      callRpc<"LINKED" | "INVITED">("share_tracking", { p_shipment_id: shipmentId, p_owner_email: email }),
    onSuccess: () => refreshTransport(queryClient),
  });
}

export function useConfirmCashReceived() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (tripId: string) => callRpc<void>("confirm_cash_received", { p_trip_id: tripId }),
    onSuccess: () => refreshTransport(queryClient),
  });
}

export function useSendCargoToAgent() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ shipmentId, agentId }: { shipmentId: string; agentId: string }) =>
      callRpc<void>("send_cargo_to_agent", { p_shipment_id: shipmentId, p_agent_id: agentId }),
    onSuccess: () => refreshTransport(queryClient),
  });
}

/* ------------------------------------------------------------------ */
/*  Prices sent by drivers                                             */
/* ------------------------------------------------------------------ */

export interface TransportQuote {
  quote_id: string;
  assignment_id: string;
  amount_ghs: number;
  note: string | null;
  status: "PENDING" | "ACCEPTED";
  created_at: string;
  driver_name: string | null;
  driver_phone: string | null;
  completed_trips: number | null;
  rating: number | null;
  registration_no: string | null;
  truck_type: string | null;
  capacity_tons: number | null;
}

export function useTransportQuotes() {
  const { user } = useAuth();
  return useQuery({
    queryKey: ["transport-quotes", user?.id],
    enabled: Boolean(user?.id),
    refetchInterval: 15_000,
    refetchOnWindowFocus: true,
    queryFn: () => callRpc<TransportQuote[]>("transport_quotes_for_me"),
  });
}

export function useAcceptQuote() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (quoteId: string) => callRpc<string>("accept_transport_quote", { p_quote_id: quoteId }),
    onSuccess: () => refreshTransport(queryClient),
  });
}

export function useRejectQuote() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (quoteId: string) => callRpc<void>("reject_transport_quote", { p_quote_id: quoteId }),
    onSuccess: () => refreshTransport(queryClient),
  });
}

/* ------------------------------------------------------------------ */
/*  Driver jobs                                                        */
/* ------------------------------------------------------------------ */

export interface DriverJob {
  assignment_id: string;
  is_direct: boolean;
  cargo_ref: string | null;
  cargo_description: string | null;
  cargo_type: string | null;
  weight_kg: number | null;
  truck_type: string;
  required_capacity_tons: number;
  pickup_at: string | null;
  route_origin: string | null;
  route_destination: string | null;
  pickup_lat: number | null;
  pickup_lng: number | null;
  destination_lat: number | null;
  destination_lng: number | null;
  notes: string | null;
  created_at: string;
  quote_id: string | null;
  quote_amount_ghs: number | null;
  quote_note: string | null;
  quote_status: "PENDING" | "ACCEPTED" | "REJECTED" | "WITHDRAWN" | null;
  payer?: Payer | null;
  payment_method?: PaymentMethod | null;
}

export function useDriverJobs(enabled = true) {
  const { user } = useAuth();
  return useQuery({
    queryKey: ["driver-jobs", user?.id],
    enabled: Boolean(user?.id) && enabled,
    refetchInterval: 15_000,
    refetchOnWindowFocus: true,
    queryFn: () => callRpc<DriverJob[]>("driver_open_jobs"),
  });
}

export function useSubmitQuote() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ assignmentId, amount, note }: { assignmentId: string; amount: number; note?: string }) =>
      callRpc<string>("submit_transport_quote", {
        p_assignment_id: assignmentId,
        p_amount_ghs: amount,
        p_note: note ?? null,
      }),
    onSuccess: () => refreshTransport(queryClient),
  });
}

export function useWithdrawQuote() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (quoteId: string) => callRpc<void>("withdraw_transport_quote", { p_quote_id: quoteId }),
    onSuccess: () => refreshTransport(queryClient),
  });
}

export function useDeclineJob() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ assignmentId, reason }: { assignmentId: string; reason?: string }) =>
      callRpc<void>("decline_transport_job", { p_assignment_id: assignmentId, p_reason: reason ?? null }),
    onSuccess: () => refreshTransport(queryClient),
  });
}

/* ------------------------------------------------------------------ */
/*  Driver's truck                                                     */
/* ------------------------------------------------------------------ */

export interface MyTruck {
  id: string;
  registration_no: string;
  truck_type: string;
  capacity_tons: number;
  make_model: string | null;
  trailer_info: string | null;
  verification_status: string;
  is_mine: boolean;
}

export function useMyTruck() {
  const { user } = useAuth();
  return useQuery({
    queryKey: ["my-truck", user?.id],
    enabled: Boolean(user?.id),
    queryFn: async () => (await callRpc<MyTruck[]>("my_truck"))[0] ?? null,
  });
}

export function useRegisterTruck() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      registrationNo: string;
      truckType: string;
      capacityTons: number;
      makeModel?: string;
      trailerInfo?: string;
    }) =>
      callRpc<string>("register_my_truck", {
        p_registration_no: input.registrationNo,
        p_truck_type: input.truckType,
        p_capacity_tons: input.capacityTons,
        p_make_model: input.makeModel ?? null,
        p_trailer_info: input.trailerInfo ?? null,
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["my-truck"] });
      void queryClient.invalidateQueries({ queryKey: ["my-driver-record"] });
      void queryClient.invalidateQueries({ queryKey: ["trucks"] });
      void queryClient.invalidateQueries({ queryKey: ["driver-jobs"] });
    },
  });
}

export function useAdminReviewTruck() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ truckId, decision, reason }: { truckId: string; decision: "VERIFIED" | "REJECTED"; reason?: string }) =>
      callRpc<void>("admin_review_truck", { p_truck_id: truckId, p_decision: decision, p_reason: reason ?? null }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["admin-table", "trucks"] }),
  });
}

/* ------------------------------------------------------------------ */
/*  During a trip                                                      */
/* ------------------------------------------------------------------ */

export interface TripPeople {
  driver_name: string | null;
  driver_phone: string | null;
  truck_registration: string | null;
  truck_type: string | null;
  truck_capacity_tons: number | null;
  customer_name: string | null;
  customer_phone: string | null;
  agent_name: string | null;
  agent_phone: string | null;
}

export function useTripPeople(tripId: string | undefined) {
  return useQuery({
    queryKey: ["trip-people", tripId],
    enabled: Boolean(tripId),
    staleTime: 60_000,
    queryFn: () => callRpc<TripPeople | null>("trip_people", { p_trip_id: tripId }),
  });
}

export function useConfirmLoading() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ tripId, complete }: { tripId: string; complete: boolean }) =>
      callRpc<void>("confirm_trip_loading", { p_trip_id: tripId, p_complete: complete }),
    onSuccess: () => refreshTransport(queryClient),
  });
}

export function useIssueDeliveryCode() {
  return useMutation({
    mutationFn: (tripId: string) => callRpc<string>("issue_trip_delivery_code", { p_trip_id: tripId }),
  });
}

export function useConfirmTripDelivery() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: { tripId: string; code: string; receiverName: string; evidence?: string[]; notes?: string }) => {
      const result = await callRpc<{ ok: boolean; error?: string }>("confirm_trip_delivery", {
        p_trip_id: input.tripId,
        p_code: input.code,
        p_receiver_name: input.receiverName,
        p_evidence: input.evidence ?? [],
        p_notes: input.notes ?? null,
      });
      if (!result.ok) throw new Error(result.error ?? "OTP_INVALID");
    },
    onSuccess: () => refreshTransport(queryClient),
  });
}

/* ------------------------------------------------------------------ */
/*  Truck problems                                                     */
/* ------------------------------------------------------------------ */

export const INCIDENT_CATEGORIES: { value: string; label: string }[] = [
  { value: "BREAKDOWN", label: "Truck breakdown" },
  { value: "TYRE", label: "Flat or burst tyre" },
  { value: "ACCIDENT", label: "Accident" },
  { value: "FUEL", label: "Out of fuel" },
  { value: "ROAD_BLOCKED", label: "Road blocked or flooded" },
  { value: "CHECKPOINT", label: "Held at checkpoint (police, customs)" },
  { value: "ROUTE_CHANGE", label: "Need to change route" },
  { value: "CARGO_ISSUE", label: "Problem with the cargo" },
  { value: "SECURITY", label: "Security threat or theft" },
  { value: "DRIVER_UNWELL", label: "Driver unwell" },
  { value: "OTHER", label: "Something else" },
];

export function incidentLabel(category: string): string {
  return INCIDENT_CATEGORIES.find((c) => c.value === category)?.label ?? category.replace(/_/g, " ");
}

export interface TripIncident {
  id: string;
  trip_id: string;
  category: string;
  description: string;
  can_continue: boolean;
  location_text: string | null;
  latitude: number | null;
  longitude: number | null;
  status: "OPEN" | "ACKNOWLEDGED" | "RESOLVED";
  update_note: string | null;
  resolved_at: string | null;
  created_at: string;
}

const INCIDENT_COLUMNS =
  "id, trip_id, category, description, can_continue, location_text, latitude, longitude, status, update_note, resolved_at, created_at";

export function useTripIncidents(tripId: string | undefined) {
  return useQuery({
    queryKey: ["trip-incidents", tripId],
    enabled: Boolean(tripId),
    refetchInterval: 20_000,
    refetchOnWindowFocus: true,
    queryFn: async (): Promise<TripIncident[]> => {
      const { data, error } = await supabase
        .from("trip_incidents" as never)
        .select(INCIDENT_COLUMNS)
        .eq("trip_id", tripId!)
        .order("created_at", { ascending: false });
      if (error) {
        if (/schema cache|does not exist/i.test(error.message)) return [];
        throw new Error(error.message);
      }
      return (data ?? []) as unknown as TripIncident[];
    },
  });
}

/** Every reported problem, newest first (administrators). */
export function useAllIncidents(enabled: boolean) {
  return useQuery({
    queryKey: ["trip-incidents", "all"],
    enabled,
    refetchInterval: 30_000,
    queryFn: async (): Promise<(TripIncident & { trip: { trip_ref: string } | null })[]> => {
      const { data, error } = await supabase
        .from("trip_incidents" as never)
        .select(`${INCIDENT_COLUMNS}, trip:trip_id (trip_ref)`)
        .order("created_at", { ascending: false })
        .limit(200);
      if (error) throw new Error(error.message);
      return (data ?? []) as unknown as (TripIncident & { trip: { trip_ref: string } | null })[];
    },
  });
}

export function useReportIncident() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      tripId: string;
      category: string;
      description: string;
      canContinue: boolean;
      locationText?: string;
      lat?: number | null;
      lng?: number | null;
    }) =>
      callRpc<string>("report_trip_incident", {
        p_trip_id: input.tripId,
        p_category: input.category,
        p_description: input.description,
        p_can_continue: input.canContinue,
        p_location_text: input.locationText ?? null,
        p_lat: input.lat ?? null,
        p_lng: input.lng ?? null,
      }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["trip-incidents"] }),
  });
}

export function useUpdateIncident() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ incidentId, status, note }: { incidentId: string; status: "ACKNOWLEDGED" | "RESOLVED"; note?: string }) =>
      callRpc<void>("update_trip_incident", { p_incident_id: incidentId, p_status: status, p_note: note ?? null }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["trip-incidents"] }),
  });
}
