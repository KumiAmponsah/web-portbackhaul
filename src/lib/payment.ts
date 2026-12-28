/** Who pays for a job. Exactly one of them does. */
export type Payer = "AGENT" | "OWNER";
export type PaymentMethod = "MOMO" | "CASH";

export const PAYER_LABEL: Record<Payer, string> = { AGENT: "Clearing agent", OWNER: "Cargo owner" };
export const METHOD_LABEL: Record<PaymentMethod, string> = { MOMO: "Mobile money", CASH: "Cash" };

const PAID_STATUSES = ["PAID", "HELD", "RELEASED", "RELEASE_REQUESTED", "AUTHORIZED", "SUCCESS"];

interface PaymentLike {
  payer_id: string | null;
  payer_party?: Payer | null;
  payment_method?: PaymentMethod | null;
  status: string;
  cash_received_at?: string | null;
}

export interface PaymentView {
  payer: Payer | null;
  /** Payments made before cash was allowed have no method: they are mobile money. */
  method: PaymentMethod;
  isCash: boolean;
  isPaid: boolean;
  /** The signed-in person is the one paying. */
  isMine: boolean;
  /** The signed-in person can pay by mobile money now. */
  canPayMomo: boolean;
  statusText: string;
}

/** Reads a payment row the same way on every screen. */
export function paymentView(
  payment: PaymentLike | null | undefined,
  viewerId: string | undefined,
  agentId: string | null | undefined,
): PaymentView | null {
  if (!payment) return null;
  const method = payment.payment_method ?? "MOMO";
  const isCash = method === "CASH";
  const isPaid = PAID_STATUSES.includes(payment.status) || Boolean(payment.cash_received_at);
  const payer = payment.payer_party ?? (payment.payer_id ? (payment.payer_id === agentId ? "AGENT" : "OWNER") : null);
  const isMine = Boolean(viewerId) && payment.payer_id === viewerId;
  return {
    payer,
    method,
    isCash,
    isPaid,
    isMine,
    canPayMomo: isMine && !isCash && !isPaid && ["PENDING", "FAILED"].includes(payment.status),
    statusText: isPaid ? (isCash ? "Paid in cash" : "Paid") : payment.status === "FAILED" ? "Failed, not paid" : payment.status === "REFUNDED" ? "Refunded" : "Not paid yet",
  };
}
