// src/hooks/use-trip-payment.ts
import { useQuery } from "@tanstack/react-query";

import { useAuth } from "@/hooks/use-auth";
import { supabase } from "@/integrations/supabase/client";
import { describeError } from "@/lib/errors";
import { paymentView, type Payer, type PaymentMethod } from "@/lib/payment";

export interface TripPayment {
  id: string;
  trip_id: string | null;
  shipment_id: string | null;
  payer_id: string | null;
  payer_party?: Payer | null;
  payment_method?: PaymentMethod | null;
  cash_received_at?: string | null;
  amount_ghs: number;
  status: string;
  provider_reference: string | null;
}

export function useTripPayment(tripId: string | null | undefined) {
  return useQuery({
    queryKey: ["trip-payment", tripId],
    enabled: Boolean(tripId),
    refetchInterval: 20_000,
    queryFn: async (): Promise<TripPayment | null> => {
      const { data, error } = await supabase
        .from("payments")
        .select("*")
        .eq("trip_id", tripId!)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error) {
        console.error("Failed to load trip payment", error.message);
        throw new Error(describeError(error));
      }
      return (data as TripPayment | null) ?? null;
    },
  });
}

/** The trip's payment plus what it means for the signed-in person. */
export function useTripPaymentView(trip: { id: string; clearing_agent_id: string | null } | null | undefined) {
  const { user } = useAuth();
  const { data: payment } = useTripPayment(trip?.id);
  return { payment: payment ?? null, view: paymentView(payment, user?.id, trip?.clearing_agent_id) };
}
