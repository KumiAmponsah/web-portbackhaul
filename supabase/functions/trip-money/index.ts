import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";

import {
  AppError,
  authorize,
  corsHeaders,
  createAdminClient,
  createUserClient,
  errorResponse,
  json,
  requireAuth,
} from "../_shared/auth.ts";

/**
 * trip-money
 *
 * Every movement of money except starting the customer's payment (payments-api):
 * checking a payment that stays waiting,
 * refunds for cancelled jobs, the commission drivers owe on cash jobs, and the
 * driver's share after delivery.
 * The database decides every amount. This function only talks to Paystack.
 *
 * Needs the secret PAYSTACK_SECRET_KEY.
 */

const PAYSTACK = "https://api.paystack.co";

interface PaystackReply<T> {
  httpStatus: number;
  ok: boolean;
  message: string;
  /** Only filled in when ok is true. */
  data: T;
}

/** Throws only when Paystack could not be reached, so the outcome is unknown. */
async function paystack<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<PaystackReply<T>> {
  const key = Deno.env.get("PAYSTACK_SECRET_KEY")?.trim();
  if (!key) throw new AppError("PAYMENT_NOT_CONFIGURED", 503);
  const res = await fetch(PAYSTACK + path, {
    method,
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(25_000),
  });
  const reply = await res.json().catch(() => ({}));
  return {
    httpStatus: res.status,
    ok: res.ok && reply.status === true,
    message: String(reply.message ?? `Paystack answered ${res.status}`),
    data: reply.data ?? null,
  };
}

/** Runs a database function and turns its error into a code the app can read. */
async function rpc<T>(admin: SupabaseClient, name: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await admin.rpc(name, args);
  if (error) throw new AppError(error.message, 400);
  return data as T;
}

/* ---------------------------------- refunds --------------------------------- */

interface PaystackRefund {
  status: string;
  amount: number;
  merchant_note: string | null;
}

async function recordRefund(admin: SupabaseClient, tripId: string, reference: string, refund: PaystackRefund): Promise<string> {
  if (refund.status === "processed" || refund.status === "failed") {
    const done = refund.status === "processed";
    await rpc(admin, "pb_finish_refund", {
      p_trip_id: tripId,
      p_reference: reference,
      p_success: done,
      p_note: done ? null : "Paystack could not complete the refund. Try again.",
    });
    return done ? "DONE" : "FAILED";
  }
  // "needs-attention" means Paystack wants the customer's details in its dashboard.
  return refund.status === "needs-attention" ? "NEEDS_ATTENTION" : "PROCESSING";
}

async function findRefund(reference: string): Promise<PaystackRefund | null> {
  const list = await paystack<PaystackRefund[]>("GET", `/refund?reference=${encodeURIComponent(reference)}`);
  if (!list.ok) {
    if (list.httpStatus === 404) return null;
    throw new AppError("PAYMENT_PROVIDER_ERROR", 502);
  }
  return (list.data ?? []).find((r) => r.merchant_note === reference) ?? null;
}

async function sendRefund(admin: SupabaseClient, tripId: string): Promise<string> {
  // Checked first, so a missing key does not use up the refund attempt.
  if (!Deno.env.get("PAYSTACK_SECRET_KEY")) throw new AppError("PAYMENT_NOT_CONFIGURED", 503);
  const claim = await rpc<{ transaction: string; reference: string; amount_pesewas: number }>(admin, "pb_claim_refund", {
    p_trip_id: tripId,
  });

  let reply: PaystackReply<PaystackRefund>;
  try {
    reply = await paystack<PaystackRefund>("POST", "/refund", {
      transaction: claim.transaction,
      amount: claim.amount_pesewas,
      reference: claim.reference,
      merchant_note: claim.reference,
      customer_note: "PortBackhaul job cancelled",
    });
  } catch (err) {
    // It may or may not have gone through: stay in progress and check later.
    console.error("Refund outcome unknown", claim.reference, err);
    return "PROCESSING";
  }
  if (reply.ok) return await recordRefund(admin, tripId, claim.reference, reply.data);
  if (reply.httpStatus === 409 || reply.httpStatus >= 500) return "PROCESSING";

  await rpc(admin, "pb_finish_refund", {
    p_trip_id: tripId,
    p_reference: claim.reference,
    p_success: false,
    p_note: reply.message,
  });
  return "FAILED";
}

async function handleRefund(req: Request, admin: SupabaseClient, userId: string, tripId: string): Promise<string> {
  const profile = await authorize(admin, userId);
  const isAdmin = profile.role === "ADMIN";
  if (isAdmin) await authorize(admin, userId, { permission: "PAYMENT_MANAGE" });

  // Read as the caller: row level security returns nothing for other people's jobs.
  const { data: row, error } = await createUserClient(req)
    .from("trip_cancellations")
    .select("refund_status, refund_reference, updated_at")
    .eq("trip_id", tripId)
    .maybeSingle();
  if (error || !row) throw new AppError("RESOURCE_NOT_AUTHORIZED", 403);

  if (row.refund_status === "PENDING" || (row.refund_status === "FAILED" && isAdmin)) return await sendRefund(admin, tripId);
  if (row.refund_status !== "PROCESSING") return row.refund_status;

  const refund = await findRefund(row.refund_reference);
  if (refund) return await recordRefund(admin, tripId, row.refund_reference, refund);
  // Paystack never received it. Wait a little before saying so.
  if (Date.now() - new Date(row.updated_at).getTime() > 15 * 60_000) {
    await rpc(admin, "pb_finish_refund", {
      p_trip_id: tripId,
      p_reference: row.refund_reference,
      p_success: false,
      p_note: "Paystack has no record of this refund. Check the Paystack dashboard, then try again.",
    });
    return "FAILED";
  }
  return "PROCESSING";
}

/* ----------------------------- customer payments ----------------------------- */

/** A mobile money prompt expires after 3 minutes. After that, no answer means not paid. */
const PROMPT_EXPIRED_MS = 5 * 60_000;
/** While Paystack still waits for the SMS code no money can move, so the payer gets longer. */
const CODE_EXPIRED_MS = 15 * 60_000;
/** An SMS code can be slow, so it isn't sent again before this. */
const NEW_CODE_AFTER_MS = 60_000;

interface PaymentProgress {
  status: string;
  reference?: string;
  /** Paystack sent the payer a code by SMS and waits for it. */
  needs_code?: boolean;
  message?: string | null;
  started_at?: string;
}

interface WaitingPayment {
  id: string;
  reference: string;
  amount_pesewas: number;
  provider_status: string | null;
  gateway_response: string | null;
  created_at: string;
  updated_at: string;
}

/** Payments still waiting for this job, oldest first. Only for the person who pays, or an administrator. */
async function waitingPayments(admin: SupabaseClient, userId: string, paymentId: string): Promise<WaitingPayment[]> {
  const profile = await authorize(admin, userId);
  const { data: payment } = await admin.from("payments").select("trip_id, payer_id").eq("id", paymentId).maybeSingle();
  if (!payment?.trip_id || (payment.payer_id !== userId && profile.role !== "ADMIN")) {
    throw new AppError("RESOURCE_NOT_AUTHORIZED", 403);
  }
  const { data, error } = await admin
    .from("payment_transactions")
    .select("id, reference, amount_pesewas, provider_status, gateway_response, created_at, updated_at")
    .eq("trip_id", payment.trip_id)
    .in("status", ["PENDING", "PROCESSING"])
    .order("created_at", { ascending: true });
  if (error) throw new AppError("PAYMENT_PROVIDER_ERROR", 500);
  return (data ?? []) as WaitingPayment[];
}

const settleCharge = (admin: SupabaseClient, reference: string, paid: boolean, amount: number, note: string | null) =>
  rpc<string>(admin, "pb_settle_charge", { p_reference: reference, p_paid: paid, p_amount_pesewas: amount, p_note: note });

const progressOf = (txn: WaitingPayment): PaymentProgress => ({
  status: "PROCESSING",
  reference: txn.reference,
  needs_code: txn.provider_status === "send_otp",
  message: txn.gateway_response,
  started_at: txn.created_at,
});

/**
 * Passes the SMS code to Paystack. After it, the network asks for the PIN on
 * the payer's own phone. The code is never stored or logged.
 */
async function submitCode(admin: SupabaseClient, userId: string, paymentId: string, code: string): Promise<PaymentProgress> {
  if (!/^\d{4,8}$/.test(code)) throw new AppError("PAYMENT_CODE_WRONG", 400);
  const txn = (await waitingPayments(admin, userId, paymentId)).pop();
  if (!txn) throw new AppError("PAYMENT_NOT_WAITING", 409);

  const save = async (providerStatus: string, message: string | null) => {
    const { error } = await admin
      .from("payment_transactions")
      .update({ provider_status: providerStatus, gateway_response: message, updated_at: new Date().toISOString() })
      .eq("id", txn.id);
    if (error) throw new AppError("PAYMENT_PROVIDER_ERROR", 500);
    return progressOf({ ...txn, provider_status: providerStatus, gateway_response: message });
  };

  // Saved first: from here money may move, so nobody can drop this payment and start a second one.
  const sent = await save("otp_sent", null);
  let reply: PaystackReply<{ status: string; amount: number; currency: string; display_text?: string; gateway_response?: string }>;
  try {
    reply = await paystack("POST", "/charge/submit_otp", { otp: code, reference: txn.reference });
  } catch {
    return sent; // It may have been accepted. The normal check finds out.
  }
  if (!reply.ok && reply.httpStatus >= 500) return sent;
  if (!reply.ok || reply.data.status === "send_otp") {
    await save("send_otp", null);
    throw new AppError("PAYMENT_CODE_WRONG", 400);
  }

  const { status } = reply.data;
  if (status === "success" && reply.data.currency === "GHS") {
    return { status: await settleCharge(admin, txn.reference, true, reply.data.amount, null), reference: txn.reference };
  }
  if (status === "failed") {
    const reason = reply.data.gateway_response ?? "The network declined the payment.";
    return { status: await settleCharge(admin, txn.reference, false, 0, reason), reference: txn.reference, message: reason };
  }
  return await save(status, reply.data.display_text ?? null);
}

/** Drops a payment whose code never arrived, so the payer can ask for a new one. No money can move without the code. */
async function dropUncodedPayment(admin: SupabaseClient, userId: string, paymentId: string): Promise<PaymentProgress> {
  const progress = await checkPayment(admin, userId, paymentId);
  if (progress.status !== "PROCESSING" || !progress.reference) return progress;
  if (!progress.needs_code) throw new AppError("PAYMENT_NOT_WAITING", 409);
  if (Date.now() - new Date(progress.started_at!).getTime() < NEW_CODE_AFTER_MS) throw new AppError("PAYMENT_CODE_TOO_SOON", 409);
  return { status: await settleCharge(admin, progress.reference, false, 0, "A new code was asked for.") };
}

/**
 * Asks Paystack about payments that are still waiting for a job. Normally the
 * webhook settles them; this covers a message that never arrived.
 */
async function checkPayment(admin: SupabaseClient, userId: string, paymentId: string): Promise<PaymentProgress> {
  let result: PaymentProgress = { status: "NONE" };
  for (const txn of await waitingPayments(admin, userId, paymentId)) {
    const reply = await paystack<{ status: string; amount: number; currency: string }>("GET", `/transaction/verify/${encodeURIComponent(txn.reference)}`);
    // Counted from the last step, so a code typed late still leaves time for the PIN.
    const waited = Date.now() - new Date(txn.updated_at ?? txn.created_at).getTime();
    const expired = waited > (txn.provider_status === "send_otp" ? CODE_EXPIRED_MS : PROMPT_EXPIRED_MS);
    const unknown = !reply.ok && (reply.httpStatus === 404 || /not found/i.test(reply.message));
    if (!reply.ok && !unknown) throw new AppError("PAYMENT_PROVIDER_ERROR", 502);

    const status = reply.ok ? reply.data.status : "unknown";
    const paid = reply.ok && status === "success" && reply.data.currency === "GHS";
    if (paid || ["failed", "reversed"].includes(status) || expired) {
      const note = paid ? null : "The payment was not approved in time. You can try again.";
      const settled = await settleCharge(admin, txn.reference, paid, reply.ok ? reply.data.amount : 0, note);
      result = { status: settled, reference: txn.reference, message: note };
    } else {
      result = progressOf(txn);
    }
  }
  return result;
}

/* ----------------------------- paying the driver ----------------------------- */

interface PaystackTransfer {
  status: string;
}

interface Transfer {
  reference: string;
  recipient: string;
  amount_pesewas: number;
  reason: string;
}

const TRANSFER_FAILED = ["failed", "reversed", "rejected", "blocked", "abandoned"];

async function recordTransfer(admin: SupabaseClient, reference: string, status: string): Promise<string> {
  const failed = TRANSFER_FAILED.includes(status);
  if (status === "success" || failed) {
    await rpc(admin, "pb_finish_driver_transfer", {
      p_reference: reference,
      p_success: !failed,
      p_note: failed ? `Paystack says the transfer is ${status}.` : null,
    });
    return failed ? "FAILED" : "SUCCESS";
  }
  // "otp" means Paystack wants a person to approve the transfer in its dashboard.
  return status === "otp" ? "NEEDS_ATTENTION" : "PROCESSING";
}

/** Safe to repeat: Paystack never pays the same reference twice. */
async function sendTransfer(admin: SupabaseClient, transfer: Transfer): Promise<string> {
  let reply: PaystackReply<PaystackTransfer>;
  try {
    reply = await paystack<PaystackTransfer>("POST", "/transfer", {
      source: "balance",
      amount: transfer.amount_pesewas,
      recipient: transfer.recipient,
      reference: transfer.reference,
      reason: transfer.reason,
      currency: "GHS",
    });
  } catch (err) {
    // It may or may not have gone through: stay in progress and check later.
    console.error("Transfer outcome unknown", transfer.reference, err);
    return "PROCESSING";
  }
  if (reply.ok) return await recordTransfer(admin, transfer.reference, reply.data.status);
  if (reply.httpStatus >= 500 || reply.httpStatus === 409 || /reference/i.test(reply.message)) return "PROCESSING";
  await rpc(admin, "pb_finish_driver_transfer", { p_reference: transfer.reference, p_success: false, p_note: reply.message });
  return "FAILED";
}

async function payDriver(admin: SupabaseClient, userId: string, tripId: string): Promise<string> {
  const profile = await authorize(admin, userId);
  const isAdmin = profile.role === "ADMIN";
  if (isAdmin) {
    await authorize(admin, userId, { permission: "PAYMENT_MANAGE" });
  } else {
    const { data: trip } = await admin.from("trip_assignments").select("driver_id").eq("id", tripId).maybeSingle();
    const { data: driver } = await admin.from("drivers").select("id").eq("profile_id", userId).maybeSingle();
    if (!trip || !driver || trip.driver_id !== driver.id) throw new AppError("RESOURCE_NOT_AUTHORIZED", 403);
  }

  const { data: open, error } = await admin
    .from("driver_transfers")
    .select("reference, recipient_code, amount_ghs")
    .eq("trip_id", tripId)
    .eq("status", "PROCESSING")
    .maybeSingle();
  if (error) throw new AppError("PAYMENT_PROVIDER_ERROR", 500);

  if (open) {
    const found = await paystack<PaystackTransfer>("GET", `/transfer/verify/${encodeURIComponent(open.reference)}`);
    if (found.ok) return await recordTransfer(admin, open.reference, found.data.status);
    if (found.httpStatus !== 404 && !/not found/i.test(found.message)) throw new AppError("PAYMENT_PROVIDER_ERROR", 502);
    // Paystack never received it: send the same reference again.
    return await sendTransfer(admin, {
      reference: open.reference,
      recipient: open.recipient_code,
      amount_pesewas: Math.round(Number(open.amount_ghs) * 100),
      reason: "PortBackhaul",
    });
  }

  if (!Deno.env.get("PAYSTACK_SECRET_KEY")) throw new AppError("PAYMENT_NOT_CONFIGURED", 503);
  const claim = await rpc<Transfer>(admin, "pb_claim_driver_transfer", { p_trip_id: tripId, p_by_admin: isAdmin });
  return await sendTransfer(admin, claim);
}

/* -------------------------------- commission -------------------------------- */

/** Asks Paystack about the driver's recent attempts. Returns true when one was paid. */
async function checkCommission(admin: SupabaseClient, driverId: string): Promise<boolean> {
  const { data, error } = await admin
    .from("commission_payments")
    .select("reference, status")
    .eq("driver_profile_id", driverId)
    .neq("status", "SUCCESS")
    .gte("created_at", new Date(Date.now() - 2 * 86_400_000).toISOString());
  if (error) throw new AppError("PAYMENT_PROVIDER_ERROR", 500);

  let paid = false;
  for (const attempt of data ?? []) {
    const reply = await paystack<{ status: string; currency: string; amount: number }>(
      "GET",
      `/transaction/verify/${encodeURIComponent(attempt.reference)}`,
    );
    if (!reply.ok) continue;
    if (reply.data.status === "success" && reply.data.currency === "GHS") {
      await rpc(admin, "pb_finish_commission_payment", {
        p_reference: attempt.reference,
        p_success: true,
        p_amount_pesewas: reply.data.amount,
      });
      paid = true;
    } else if (attempt.status === "PENDING" && ["failed", "abandoned", "reversed"].includes(reply.data.status)) {
      await rpc(admin, "pb_finish_commission_payment", { p_reference: attempt.reference, p_success: false });
    }
  }
  return paid;
}

/** Only our own site may receive the driver back after paying. */
function returnUrl(req: Request): string {
  const origin = req.headers.get("Origin") ?? "";
  const known = /^https:\/\/(www\.)?portbackhaul\.app$|^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
  return `${known ? origin : "https://portbackhaul.app"}/app/driver/earnings?commission=1`;
}

async function startCommission(req: Request, admin: SupabaseClient, driverId: string, email: string | null) {
  if (!email) throw new AppError("EMAIL_REQUIRED", 400);
  if (await checkCommission(admin, driverId)) return { paid: true, url: null };

  const reference = `pbcommission-${crypto.randomUUID()}`;
  const amount = await rpc<number>(admin, "pb_start_commission_payment", { p_driver: driverId, p_reference: reference });
  const reply = await paystack<{ authorization_url: string }>("POST", "/transaction/initialize", {
    email,
    amount: String(Math.round(Number(amount) * 100)),
    currency: "GHS",
    reference,
    channels: ["mobile_money"],
    callback_url: returnUrl(req),
  });
  if (!reply.ok) {
    console.error("Commission payment not started", reply.message);
    await rpc(admin, "pb_finish_commission_payment", { p_reference: reference, p_success: false });
    throw new AppError("PAYMENT_PROVIDER_ERROR", 502);
  }
  return { paid: false, url: reply.data.authorization_url };
}

/* ----------------------- the driver's mobile money number ----------------------- */

const REMIND_AGAIN_MS = 60 * 60_000;

/** The truck's owner receives the money, so their number must exist before anyone can pay. */
async function payeeFor(admin: SupabaseClient, userId: string, paymentId: string) {
  const profile = await authorize(admin, userId);
  const { data: payment } = await admin.from("payments").select("trip_id, payer_id").eq("id", paymentId).maybeSingle();
  if (!payment?.trip_id || (payment.payer_id !== userId && profile.role !== "ADMIN")) {
    throw new AppError("RESOURCE_NOT_AUTHORIZED", 403);
  }
  const { data: trip } = await admin.from("trip_assignments").select("trip_ref, truck_id").eq("id", payment.trip_id).maybeSingle();
  const { data: truck } = await admin.from("trucks").select("owner_id").eq("id", trip?.truck_id).maybeSingle();
  if (!trip || !truck) throw new AppError("RESOURCE_NOT_AUTHORIZED", 403);
  const { data: numbers, error } = await admin.from("payment_recipients").select("id").eq("user_id", truck.owner_id);
  if (error) throw new AppError("PAYMENT_PROVIDER_ERROR", 500);
  return { payeeId: truck.owner_id as string, tripId: payment.trip_id as string, tripRef: trip.trip_ref as string, ready: numbers.length > 0 };
}

/** Asks the driver, at most once an hour, to add a mobile money number. */
async function remindDriver(admin: SupabaseClient, userId: string, paymentId: string): Promise<{ ready: boolean }> {
  const { payeeId, tripId, tripRef, ready } = await payeeFor(admin, userId, paymentId);
  if (ready) return { ready };
  const { data: recent, error } = await admin
    .from("notifications")
    .select("id, data")
    .eq("user_id", payeeId)
    .eq("event_type", "PAYMENT_TERMS")
    .gte("created_at", new Date(Date.now() - REMIND_AGAIN_MS).toISOString());
  if (error) throw new AppError("REMINDER_NOT_SENT", 500);
  if (!recent.some((n) => n.data?.add_momo_number)) {
    const { error: failed } = await admin.from("notifications").insert({
      user_id: payeeId,
      event_type: "PAYMENT_TERMS",
      title: "Add your mobile money number",
      body: `The customer wants to pay for ${tripRef}, but can't until you add your number.`,
      data: { trip_id: tripId, add_momo_number: true },
    });
    if (failed) throw new AppError("REMINDER_NOT_SENT", 500);
  }
  return { ready };
}

/* ------------------------------ checking a truck ------------------------------ */

/**
 * The driver's QR code, scanned at the loading point. Only people on the job
 * get an answer. The code stays good until the job is loaded or cancelled: the
 * driver has no way to renew one that ran out while waiting to load.
 */
async function checkTruck(admin: SupabaseClient, userId: string, code: string) {
  const profile = await authorize(admin, userId);
  const { data: qr } = await admin.from("qr_tokens").select("id, trip_id, revoked_at, scan_count").eq("token", code).maybeSingle();
  if (!qr) throw new AppError("QR_INVALID", 404);
  const { data: trip } = await admin
    .from("trip_assignments")
    .select("trip_ref, status, driver_id, truck_id, clearing_agent_id, cargo_owner_id, pickup_location_text, destination_text")
    .eq("id", qr.trip_id)
    .maybeSingle();
  if (!trip || (profile.role !== "ADMIN" && ![trip.clearing_agent_id, trip.cargo_owner_id].includes(userId))) {
    throw new AppError("QR_OTHER_JOB", 403);
  }
  const { data: truck } = await admin.from("trucks").select("registration_no").eq("id", trip.truck_id).maybeSingle();
  const { data: driver } = await admin.from("drivers").select("profile_id").eq("id", trip.driver_id).maybeSingle();
  const { data: person } = await admin.from("profiles").select("full_name").eq("id", driver?.profile_id).maybeSingle();

  const { error } = await admin
    .from("qr_tokens")
    .update({ scan_count: Number(qr.scan_count ?? 0) + 1, last_scanned_at: new Date().toISOString() })
    .eq("id", qr.id);
  if (error) console.error("QR scan not recorded", error.message);

  return {
    trip_id: qr.trip_id,
    trip_ref: trip.trip_ref,
    can_load: !qr.revoked_at && ["ASSIGNED", "DRIVER_ACCEPTED", "DRIVER_ARRIVED", "LOADING"].includes(trip.status),
    registration_no: truck?.registration_no ?? null,
    driver_name: person?.full_name ?? null,
    pickup: trip.pickup_location_text,
    destination: trip.destination_text,
  };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  try {
    const user = await requireAuth(req);
    const admin = createAdminClient();
    const body = (await req.json()) as { action?: string; trip_id?: string; payment_id?: string; code?: string };

    if (body.action === "check_payment") {
      if (!body.payment_id) throw new AppError("INVALID_ACTION", 400);
      return json(await checkPayment(admin, user.id, body.payment_id));
    }
    if (body.action === "submit_code") {
      if (!body.payment_id) throw new AppError("INVALID_ACTION", 400);
      return json(await submitCode(admin, user.id, body.payment_id, String(body.code ?? "").trim()));
    }
    if (body.action === "new_code") {
      if (!body.payment_id) throw new AppError("INVALID_ACTION", 400);
      return json(await dropUncodedPayment(admin, user.id, body.payment_id));
    }
    if (body.action === "payee_ready") {
      if (!body.payment_id) throw new AppError("INVALID_ACTION", 400);
      return json({ ready: (await payeeFor(admin, user.id, body.payment_id)).ready });
    }
    if (body.action === "remind_driver") {
      if (!body.payment_id) throw new AppError("INVALID_ACTION", 400);
      return json(await remindDriver(admin, user.id, body.payment_id));
    }
    if (body.action === "check_truck") {
      return json(await checkTruck(admin, user.id, String(body.code ?? "")));
    }
    if (body.action === "refund") {
      if (!body.trip_id) throw new AppError("INVALID_ACTION", 400);
      return json({ status: await handleRefund(req, admin, user.id, body.trip_id) });
    }
    if (body.action === "pay_driver") {
      if (!body.trip_id) throw new AppError("INVALID_ACTION", 400);
      return json({ status: await payDriver(admin, user.id, body.trip_id) });
    }
    if (body.action === "start_commission") {
      await authorize(admin, user.id, { roles: ["DRIVER"] });
      return json(await startCommission(req, admin, user.id, user.email));
    }
    if (body.action === "check_commission") {
      await authorize(admin, user.id, { roles: ["DRIVER"] });
      return json({ paid: await checkCommission(admin, user.id) });
    }
    throw new AppError("INVALID_ACTION", 400);
  } catch (err) {
    return errorResponse(err);
  }
});
