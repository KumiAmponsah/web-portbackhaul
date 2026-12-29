import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";

import { useAuth } from "@/hooks/use-auth";
import { supabase } from "@/integrations/supabase/client";
import { callRpc, functionErrorDetail } from "@/integrations/supabase/rpc";
import { describeError } from "@/lib/errors";
import type { Payer, PaymentMethod } from "@/lib/payment";

/* Cancelled jobs, refunds, and the commission drivers owe on cash jobs. */

export type RefundStatus = "NONE" | "PENDING" | "PROCESSING" | "FAILED" | "AWAITING_CASH" | "DONE";
export type DriverPayStatus = "NONE" | "IN_REVIEW" | "DUE" | "PAID";

export interface TripCancellation {
  trip_id: string;
  cancelled_by_role: "AGENT" | "DRIVER" | "ADMIN";
  stage: string;
  reason: string;
  payer_id: string | null;
  payer_party: Payer | null;
  method: PaymentMethod;
  paid_ghs: number;
  refund_ghs: number;
  refunded_ghs: number;
  refund_status: RefundStatus;
  driver_ghs: number;
  driver_pay_status: DriverPayStatus;
  created_at: string;
}

export interface CancelTerms {
  side: "AGENT" | "DRIVER";
  stage: string;
  method: PaymentMethod;
  paid_ghs: number;
  refund_ghs: number;
  driver_ghs: number;
  in_review: boolean;
}

const CANCELLATION_COLUMNS =
  "trip_id, cancelled_by_role, stage, reason, payer_id, payer_party, method, paid_ghs, refund_ghs, refunded_ghs, refund_status, driver_ghs, driver_pay_status, created_at";

const isMissingTable = (message: string) => /schema cache|does not exist/i.test(message);

function refreshMoney(queryClient: QueryClient) {
  for (const key of [
    "driver-transfers", "admin-driver-payments", "payouts", "trip-cancellation", "open-refunds", "my-commission", "admin-commissions", "trips", "trip", "trip-history", "trip-payment",
    "payments", "shipments", "shipment", "assignments", "my-assignments", "driver-jobs", "transport-quotes",
  ]) {
    void queryClient.invalidateQueries({ queryKey: [key] });
  }
}

/** Refunds and commission payments go through the `trip-money` edge function, which holds the Paystack key. */
async function callTripMoney<T>(action: string, payload: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await supabase.functions.invoke("trip-money", { body: { action, ...payload } });
  if (error) {
    const detail = await functionErrorDetail(error);
    // The function has not been switched on in Supabase yet.
    if (/not[ _]found|Failed to send a request/i.test(detail)) throw new Error(describeError("PAYMENT_NOT_CONFIGURED"));
    throw new Error(describeError(detail, "Payment request failed."));
  }
  return data as T;
}

/** "NONE" means no payment is waiting. */
export interface PaymentProgress {
  status: "NONE" | "PROCESSING" | "SUCCESS" | "FAILED";
  reference?: string;
  /** The payer got a code by SMS and must type it in the app. */
  needs_code?: boolean;
  message?: string | null;
  started_at?: string;
}

/** The code Paystack sent by SMS. Never the mobile money PIN. */
export const submitPaymentCode = (paymentId: string, code: string) =>
  callTripMoney<PaymentProgress>("submit_code", { payment_id: paymentId, code });

export const requestNewPaymentCode = (paymentId: string) =>
  callTripMoney<PaymentProgress>("new_code", { payment_id: paymentId });

/** False when the driver has no mobile money number yet. If we can't tell, the payment itself decides. */
export async function isPayeeReady(paymentId: string): Promise<boolean> {
  try {
    return (await callTripMoney<{ ready: boolean }>("payee_ready", { payment_id: paymentId })).ready;
  } catch {
    return true;
  }
}

/** Sends the driver a notification. Returns ready when they added the number in the meantime. */
export const remindDriver = (paymentId: string) => callTripMoney<{ ready: boolean }>("remind_driver", { payment_id: paymentId });

export interface TruckCheckResult {
  trip_id: string;
  trip_ref: string;
  can_load: boolean;
  registration_no: string | null;
  driver_name: string | null;
  pickup: string | null;
  destination: string | null;
}

/** The code inside a driver's QR code. */
export const checkTruck = (code: string) => callTripMoney<TruckCheckResult>("check_truck", { code });

/** Asks Paystack about a payment that is still waiting. Best effort: Paystack's own message normally settles it. */
export async function checkWaitingPayment(paymentId: string): Promise<PaymentProgress | null> {
  try {
    return await callTripMoney<PaymentProgress>("check_payment", { payment_id: paymentId });
  } catch (error) {
    console.warn("Could not check the payment", error);
    return null;
  }
}

/* ------------------------------ cancellations ------------------------------ */

export function useTripCancellation(tripId: string | undefined, cancelled: boolean) {
  return useQuery({
    queryKey: ["trip-cancellation", tripId],
    enabled: Boolean(tripId) && cancelled,
    refetchInterval: 30_000,
    queryFn: async (): Promise<TripCancellation | null> => {
      const { data, error } = await supabase
        .from("trip_cancellations" as never)
        .select(CANCELLATION_COLUMNS)
        .eq("trip_id", tripId!)
        .maybeSingle();
      if (error) {
        if (isMissingTable(error.message)) return null;
        throw new Error(describeError(error));
      }
      return data as unknown as TripCancellation | null;
    },
  });
}

/** Refunds still on their way to the signed-in person. */
export function useOpenRefunds() {
  const { user } = useAuth();
  return useQuery({
    queryKey: ["open-refunds", user?.id],
    enabled: Boolean(user?.id),
    refetchInterval: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("trip_cancellations" as never)
        .select("trip_id, method, refund_ghs, refunded_ghs, refund_status, trip:trip_assignments(trip_ref, clearing_agent_id), payer_id")
        .in("refund_status", ["PENDING", "PROCESSING", "FAILED", "AWAITING_CASH"])
        .order("created_at", { ascending: false });
      if (error) {
        if (isMissingTable(error.message)) return [];
        throw new Error(describeError(error));
      }
      const rows = (data ?? []) as unknown as (Pick<
        TripCancellation,
        "trip_id" | "method" | "refund_ghs" | "refunded_ghs" | "refund_status" | "payer_id"
      > & { trip: { trip_ref: string; clearing_agent_id: string | null } | null })[];
      return rows.filter((r) => (r.payer_id ?? r.trip?.clearing_agent_id) === user!.id);
    },
  });
}

export function useCancelPreview(tripId: string, enabled: boolean) {
  return useQuery({
    queryKey: ["cancel-preview", tripId],
    enabled,
    staleTime: 0,
    gcTime: 0,
    retry: false,
    queryFn: () => callRpc<CancelTerms>("cancel_trip_preview", { p_trip_id: tripId }),
  });
}

export function useCancelTrip() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: { tripId: string; reason: string; driverAbsent: boolean }) => {
      const terms = await callRpc<CancelTerms>("cancel_trip", {
        p_trip_id: input.tripId,
        p_reason: input.reason,
        p_driver_absent: input.driverAbsent,
      });
      if (terms.method === "MOMO" && terms.refund_ghs > 0) {
        // The job is cancelled either way. If this fails, an administrator sees the refund waiting and sends it.
        await callTripMoney("refund", { trip_id: input.tripId }).catch((error: Error) =>
          console.error("Refund not sent yet", error.message),
        );
      }
      return terms;
    },
    onSettled: () => refreshMoney(queryClient),
  });
}

export function useConfirmCashRefunded() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (tripId: string) => callRpc<void>("confirm_cash_refunded", { p_trip_id: tripId }),
    onSettled: () => refreshMoney(queryClient),
  });
}

/** Sends a refund that is waiting, or asks Paystack how far it is. */
export function useSendRefund() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (tripId: string) =>
      (await callTripMoney<{ status: RefundStatus | "NEEDS_ATTENTION" }>("refund", { trip_id: tripId })).status,
    onSettled: () => refreshMoney(queryClient),
  });
}

/* ------------------------------- commission -------------------------------- */

export type DueStatus = "OWED" | "PAID" | "WAIVED" | "VOID";

export interface MyCommission {
  blocked: boolean;
  to_pay_ghs: number;
  later_ghs: number;
  pay_by: string | null;
  pending_reference: string | null;
  items: {
    trip_id: string;
    trip_ref: string;
    trip_amount_ghs: number;
    rate_percent: number;
    amount_ghs: number;
    status: DueStatus;
    due_at: string | null;
    settled_at: string | null;
  }[];
  cash_to_return: { trip_id: string; trip_ref: string; amount_ghs: number }[];
}

export function useMyCommission() {
  const { user, profile } = useAuth();
  return useQuery({
    queryKey: ["my-commission", user?.id],
    enabled: profile?.role === "DRIVER" && profile.account_status === "APPROVED",
    refetchInterval: 60_000,
    queryFn: () => callRpc<MyCommission>("my_commission"),
  });
}

export function useStartCommissionPayment() {
  return useMutation({
    mutationFn: () => callTripMoney<{ paid: boolean; url: string | null }>("start_commission"),
  });
}

export function useCheckCommissionPayment() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => callTripMoney<{ paid: boolean }>("check_commission"),
    onSettled: () => refreshMoney(queryClient),
  });
}

/* ----------------------------- paying the driver ---------------------------- */

export type TransferStatus = "PROCESSING" | "SUCCESS" | "FAILED" | "NEEDS_ATTENTION";

export interface DriverTransfer {
  trip_id: string;
  kind: "FARE" | "CALLOUT";
  amount_ghs: number;
  deducted_ghs: number;
  status: "PROCESSING" | "SUCCESS" | "FAILED";
  created_at: string;
}

/** Money sent to the signed-in driver, newest first. */
export function useMyTransfers() {
  const { user } = useAuth();
  return useQuery({
    queryKey: ["driver-transfers", user?.id],
    enabled: Boolean(user?.id),
    refetchInterval: 60_000,
    queryFn: async (): Promise<DriverTransfer[]> => {
      const { data, error } = await supabase
        .from("driver_transfers" as never)
        .select("trip_id, kind, amount_ghs, deducted_ghs, status, created_at")
        .eq("driver_profile_id", user!.id)
        .order("created_at", { ascending: false });
      if (error) {
        if (isMissingTable(error.message)) return [];
        throw new Error(describeError(error));
      }
      return (data ?? []) as unknown as DriverTransfer[];
    },
  });
}

/** Sends the driver's share, or asks Paystack how far it is. The server decides the amount and pays only once. */
export function usePayDriver() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (tripId: string) => (await callTripMoney<{ status: TransferStatus }>("pay_driver", { trip_id: tripId })).status,
    onSettled: () => refreshMoney(queryClient),
  });
}

/* ------------------------------ administrator ------------------------------ */

export interface AdminDue {
  id: string;
  trip_id: string;
  trip_ref: string;
  driver_name: string | null;
  driver_phone: string | null;
  trip_amount_ghs: number;
  rate_percent: number;
  amount_ghs: number;
  status: DueStatus;
  due_at: string | null;
  settled_at: string | null;
  note: string | null;
  created_at: string;
  overdue: boolean | null;
}

export interface AdminCancellation {
  trip_id: string;
  trip_ref: string;
  cancelled_by_role: TripCancellation["cancelled_by_role"];
  stage: string;
  reason: string;
  payer_party: Payer | null;
  method: PaymentMethod;
  paid_ghs: number;
  refund_ghs: number;
  refund_status: RefundStatus;
  refund_reference: string | null;
  refund_note: string | null;
  driver_ghs: number;
  driver_pay_status: DriverPayStatus;
  created_at: string;
  payer_name: string | null;
  payer_phone: string | null;
  driver_name: string | null;
  driver_phone: string | null;
}

export function useAdminCommissions() {
  const { hasPermission } = useAuth();
  return useQuery({
    queryKey: ["admin-commissions"],
    enabled: hasPermission("ADMIN_VIEW"),
    refetchInterval: 60_000,
    queryFn: () => callRpc<{ dues: AdminDue[]; cancellations: AdminCancellation[] }>("admin_commissions_and_refunds"),
  });
}

export function useSettleCommission() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, action, note }: { id: string; action: "PAID" | "WAIVED"; note: string }) =>
      callRpc<void>("admin_settle_commission", { p_due_id: id, p_action: action, p_note: note }),
    onSettled: () => refreshMoney(queryClient),
  });
}

export type CancellationAction = "REFUND_DONE" | "DRIVER_PAID" | "DRIVER_CAME" | "DRIVER_ABSENT";

export function useSettleCancellation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ tripId, action, note }: { tripId: string; action: CancellationAction; note: string }) =>
      callRpc<void>("admin_settle_cancellation", { p_trip_id: tripId, p_action: action, p_note: note }),
    onSettled: () => refreshMoney(queryClient),
  });
}

export function useAdminCancelTrip() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { tripId: string; refund: number; driver: number; reason: string }) =>
      callRpc<void>("admin_cancel_trip", {
        p_trip_id: input.tripId,
        p_refund_ghs: input.refund,
        p_driver_ghs: input.driver,
        p_reason: input.reason,
      }),
    onSettled: () => refreshMoney(queryClient),
  });
}

export interface AdminDriverPayment {
  trip_id: string;
  trip_ref: string;
  driver_name: string | null;
  driver_phone: string | null;
  amount_ghs: number;
  status: string;
  created_at: string;
  deducted_ghs: number | null;
  sent_ghs: number | null;
  note: string | null;
  transfer_status: DriverTransfer["status"] | null;
  on_hold: boolean;
}

export function useAdminDriverPayments() {
  const { hasPermission } = useAuth();
  return useQuery({
    queryKey: ["admin-driver-payments"],
    enabled: hasPermission("ADMIN_VIEW"),
    refetchInterval: 60_000,
    queryFn: () => callRpc<AdminDriverPayment[]>("admin_driver_payments"),
  });
}

export function useMarkDriverPaid() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ tripId, note }: { tripId: string; note: string }) =>
      callRpc<void>("admin_mark_driver_paid", { p_trip_id: tripId, p_note: note }),
    onSettled: () => refreshMoney(queryClient),
  });
}
