import type { PostgrestError } from "@supabase/supabase-js";

/** Structured authorization / workflow error codes raised by backend functions. */
export const ERROR_MESSAGES: Record<string, string> = {
  ACCOUNT_PENDING: "Your account is still under verification, so this action is not available yet.",
  ACCOUNT_REJECTED: "Your verification was not approved, so this action is not available.",
  ACCOUNT_SUSPENDED: "Your account is temporarily suspended. Contact platform support for assistance.",
  ACCOUNT_BLOCKED: "Your account has been blocked from using this platform.",
  VERIFICATION_REQUIRED: "Complete your verification before performing this action.",
  ROLE_NOT_AUTHORIZED: "Your role does not permit this action.",
  RESOURCE_NOT_AUTHORIZED: "You do not have access to this record.",
  ADMIN_PERMISSION_REQUIRED: "You do not have the administrative permission required for this action.",
  REASON_REQUIRED: "A reason is required for this action.",
  INVALID_STATUS_TRANSITION: "That status change is not allowed from the current state.",
  INVALID_ACTION: "That action is not recognised.",
  DUPLICATE_ASSIGNMENT: "This job has already been responded to.",
  DOCUMENTS_REQUIRED: "Upload at least one document before submitting for verification.",
  QR_INVALID: "This QR code is not valid.",
  QR_OTHER_JOB: "This truck is not for one of your jobs. Do not load it. Check that you are signed in to the right account.",
  QR_EXPIRED: "This QR code has expired. Ask the driver to refresh it.",
  QR_REVOKED: "This QR code has been revoked.",
  TRIP_NOT_ACTIVE: "This trip is no longer active and cannot be verified.",
  OTP_INVALID: "The delivery code is incorrect.",
  OTP_NOT_ISSUED: "No delivery code has been issued for this trip yet.",
  RECEIVER_NAME_REQUIRED: "Enter the name of the person receiving the cargo.",
  TRUCK_UNAVAILABLE: "That truck is no longer available.",
  GPS_UNAVAILABLE: "Location is unavailable. Enable location access and try again.",
  EMAIL_PROVIDER_NOT_CONFIGURED: "Email delivery is not configured yet. Please contact platform support.",
  EMAIL_SEND_FAILED: "We couldn't send the verification email. Please try again in a few minutes.",
  EMAIL_RATE_LIMITED: "Too many emails requested. Please wait a few minutes and try again.",
  EMAIL_ALREADY_REGISTERED: "An account with this email already exists. Try signing in instead.",
  EMAIL_INVALID: "Enter a valid email address.",
  WEAK_PASSWORD: "Use a password of at least 8 characters.",
  INVALID_REDIRECT: "Could not start the verification flow. Please try again.",
  SIGNUP_FAILED: "Could not create your account. Please try again.",
  PAYMENT_PROVIDER_ERROR: "The payment provider could not complete this request. Please try again shortly.",
  RECIPIENT_REQUIRED: "The driver has not added a mobile money number yet, so this job can't be paid by mobile money.",
  REMINDER_NOT_SENT: "We couldn't send the message to the driver. Please call them instead.",
  PAYOUT_DETAILS_LOCKED: "These payout details are locked because a settlement is already in progress.",
  INVALID_PHONE: "Enter a valid Ghana mobile money number (e.g. 024 123 4567).",
  INVALID_MOMO_NETWORK: "Choose a supported mobile money network (MTN, Telecel or AirtelTigo).",
  INVALID_AMOUNT: "Enter a valid payment amount.",
  EMAIL_REQUIRED: "An email address is required by the payment provider. Add one to your profile.",
  REQUEST_NO_LONGER_AVAILABLE: "This job is no longer open. The customer may have chosen another driver or cancelled it.",
  REQUEST_ALREADY_OPEN: "This cargo already has an open truck request. Accept a price or cancel that request first.",
  TRUCK_DOES_NOT_MATCH_REQUEST: "Your truck type or capacity does not match this request.",
  NO_TRUCK_LINKED: "Add your truck under My Truck before sending prices.",
  TRUCK_NOT_VERIFIED: "Your truck is still waiting for approval by an administrator.",
  TRUCK_ALREADY_REGISTERED: "A truck with that registration number is already on the platform.",
  TRUCK_MANAGED_BY_OWNER: "Your truck is managed by its owner. Ask an administrator to change its details.",
  DRIVER_NOT_VERIFIED: "Your driver account must be verified before you can take jobs.",
  DRIVER_BUSY: "Finish your current trip before taking another job.",
  ROUTE_REQUIRED: "Choose both a pickup point and a destination.",
  DESCRIPTION_REQUIRED: "Describe the cargo or the problem.",
  CAPACITY_REQUIRED: "Enter the truck capacity in tons.",
  REGISTRATION_REQUIRED: "Enter the truck registration number.",
  AGENT_REQUESTS_TRUCK: "Only a clearing agent can request a truck. Send this cargo to your clearing agent.",
  AGENT_CONFIRMS_LOADING: "The clearing agent confirms loading for this trip.",
  PAYER_REQUIRED: "Choose who pays (clearing agent or cargo owner) and how, before accepting a price.",
  OWNER_NOT_LINKED:
    "The cargo owner can't pay by mobile money until their account is approved and linked to this cargo. Share tracking with them first, or choose another way to pay.",
  CONSIGNEE_REQUIRED: "Enter the consignee's name and a valid phone number.",
  OWNER_EMAIL_INVALID: "Enter the cargo owner's email address.",
  OWNER_EMAIL_WRONG_ROLE: "That email belongs to an account that is not a cargo owner. Ask the owner for the email they track cargo with.",
  TRACKING_LOCKED: "The cargo owner can't be changed: they sent this cargo themselves, or it is already being loaded.",
  ALREADY_PAID: "This job is already paid, so the payment arrangement can't change.",
  PAYMENT_IN_PROGRESS: "A mobile money payment is in progress for this job. Wait for it to finish, then try again.",
  NOT_A_CASH_JOB: "This job is paid by mobile money, not cash.",
  CANCEL_AFTER_LOADING:
    "The truck is already being loaded, so this job can't be cancelled here. Report an issue on the cargo page and an administrator will decide.",
  TRIP_CANCELLED: "This job was cancelled, so no payment can be made on it.",
  PAYOUT_STARTED: "The driver's payment has already started for this job, so it can't be cancelled or refunded here. Contact support.",
  REFUND_IN_PROGRESS: "Paystack is still working on the refund. Wait for it to finish, then try again.",
  REFUND_NO_REFERENCE: "No Paystack payment was found for this job. Refund it in the Paystack dashboard, then mark it as refunded another way.",
  COMMISSION_OVERDUE:
    "You owe PortBackhaul money from an earlier cash job. Open Earnings to settle it, then you can price new jobs.",
  LOCATION_BLOCKED: "Location is blocked for this site. Allow it in your browser or phone settings, then try again.",
  LOCATION_NOT_FOUND: "We couldn't find your location. Check that location is on in your phone's settings, then try again.",
  LOCATION_UNSUPPORTED: "This page can't use your location. Open PortBackhaul at https://portbackhaul.app.",
  PAYMENT_CODE_WRONG: "That code was not accepted. Check the latest SMS and try again, or ask for a new code.",
  PAYMENT_CODE_TOO_SOON: "Please wait a minute before asking for a new code. The SMS can be slow.",
  PAYMENT_NOT_WAITING: "This payment is no longer waiting for a code. Close this window and check the trip.",
  NOTHING_TO_PAY: "There is nothing to pay right now.",
  PAYOUT_DONE: "This has already been paid.",
  PAYOUT_IN_PROGRESS: "Paystack is already sending this payment. Check again in a few minutes.",
  PAYOUT_WAITING: "This payment didn't go through a short while ago. PortBackhaul has been told. You can try again in an hour.",
  PAYOUT_ON_HOLD: "A reported issue on this cargo is still open. The driver is paid once an administrator settles it.",
  PAYOUT_TOO_SMALL: "This amount is below the smallest transfer Paystack allows. PortBackhaul will pay it another way.",
  PAYMENT_NOT_CONFIGURED: "This payment isn't switched on yet. Please contact PortBackhaul.",
  OTP_LOCKED: "Too many wrong codes. Ask the customer to issue a new delivery code.",
};

/**
 * Converts any Supabase / network failure into a human-readable message,
 * preferring our structured backend error codes when present.
 */
export function describeError(error: unknown, fallback = "Something went wrong. Please try again."): string {
  if (!error) return fallback;

  const raw =
    typeof error === "string"
      ? error
      : ((error as PostgrestError)?.message ?? (error as Error)?.message ?? "");

  if (!raw) return fallback;

  if (import.meta.env.DEV) {
    const err = error as { code?: string; status?: number };
    console.error(
      `[auth-error] code=${err.code ?? "n/a"} status=${err.status ?? "n/a"} message=${raw.slice(0, 500)}`,
    );
  }

  for (const code of Object.keys(ERROR_MESSAGES)) {
    if (raw.includes(code)) return ERROR_MESSAGES[code];
  }

  if (/Failed to fetch|NetworkError|network request failed/i.test(raw)) {
    return "Network unavailable. Check your connection and try again.";
  }
  if (/row-level security|violates row-level/i.test(raw)) {
    return "You are not authorised to perform this action.";
  }
  if (/duplicate key/i.test(raw)) {
    return "That record already exists.";
  }
  if (/Invalid login credentials/i.test(raw)) {
    return "Incorrect email or password.";
  }
  if (/Email not confirmed/i.test(raw)) {
    return "Please verify your email address before signing in.";
  }
  if (/User already registered/i.test(raw)) {
    return "An account with this email already exists. Try signing in instead.";
  }
  if (/error sending (confirmation|invite|magic link|recovery) email/i.test(raw)) {
    return "We couldn't send your verification email. Please try again in a few minutes.";
  }

  return raw;
}

/** Extracts the structured error code when the backend raised one. */
export function errorCode(error: unknown): string | null {
  const raw = typeof error === "string" ? error : ((error as Error)?.message ?? "");
  for (const code of Object.keys(ERROR_MESSAGES)) {
    if (raw.includes(code)) return code;
  }
  return null;
}