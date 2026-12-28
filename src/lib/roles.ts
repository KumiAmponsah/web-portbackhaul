export const ROLES = ["CARGO_OWNER", "CLEARING_AGENT", "DRIVER", "ADMIN"] as const;

export type Role = (typeof ROLES)[number];

/** Roles a person may select at registration. ADMIN is never self-assignable. */
export const SIGNUP_ROLES: readonly Role[] = ["CARGO_OWNER", "CLEARING_AGENT", "DRIVER"];

/** The two sides that follow a cargo. Only the clearing agent requests trucks. */
export const CUSTOMER_ROLES: readonly Role[] = ["CARGO_OWNER", "CLEARING_AGENT"];

export const ROLE_LABEL: Record<Role, string> = {
  CARGO_OWNER: "Cargo Owner",
  CLEARING_AGENT: "Clearing Agent",
  DRIVER: "Driver",
  ADMIN: "Administrator",
};

export const ROLE_BLURB: Record<Role, string> = {
  CARGO_OWNER: "Consignee or importer. Track your goods, driver and truck from origin to destination.",
  CLEARING_AGENT: "Handle clearance, request trucks, choose the price and share tracking with the cargo owner.",
  DRIVER: "Set your price for jobs, run trips and confirm delivery.",
  ADMIN: "Platform operator.",
};

/** Must match the profiles_account_status_check constraint in the database. */
export type AccountStatus =
  | "PENDING_APPROVAL"
  | "UNDER_REVIEW"
  | "APPROVED"
  | "REJECTED"
  | "SUSPENDED"
  | "BLOCKED";

/** Accounts an administrator still has to decide on. */
export const WAITING_ACCOUNT_STATUSES: readonly AccountStatus[] = ["PENDING_APPROVAL", "UNDER_REVIEW"];

export type VerificationStatus =
  | "NOT_SUBMITTED"
  | "SUBMITTED"
  | "UNDER_REVIEW"
  | "MORE_INFO_REQUESTED"
  | "VERIFIED"
  | "REJECTED"
  | "EXPIRED";

export type AdminPermission =
  | "USER_APPROVE"
  | "USER_REJECT"
  | "USER_SUSPEND"
  | "USER_BLOCK"
  | "USER_UNBLOCK"
  | "DOCUMENT_REVIEW"
  | "USER_VIEW"
  | "ADMIN_VIEW"
  | "SETTINGS_MANAGE"
  | "PAYMENT_MANAGE"
  | "DISPUTE_MANAGE";

/** The dashboard home route for each role. */
export const ROLE_HOME: Record<Role, string> = {
  CARGO_OWNER: "/app/owner",
  CLEARING_AGENT: "/app/agent/trips",
  DRIVER: "/app/driver",
  ADMIN: "/admin",
};

/** Home route for any role string, including ones this app does not know. */
export function roleHome(role: string | null | undefined): string {
  return (role && ROLE_HOME[role as Role]) || "/app/account-status";
}

export const ACCOUNT_STATUS_MESSAGE: Record<Exclude<AccountStatus, "APPROVED">, string> = {
  PENDING_APPROVAL:
    "Your account is under verification. You will receive a notification once your account has been reviewed.",
  UNDER_REVIEW: "An administrator is reviewing your account. You will be able to continue once it is approved.",
  REJECTED:
    "Your verification was not approved. Please review the reason and resubmit the required information if permitted.",
  SUSPENDED: "Your account is temporarily suspended. Please contact platform support for assistance.",
  BLOCKED:
    "Your account has been blocked from using this platform. Please contact platform support if you believe this was an error.",
};
