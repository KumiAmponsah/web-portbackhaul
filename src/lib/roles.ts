export const ROLES = ["CARGO_OWNER", "CLEARING_AGENT", "DRIVER", "ADMIN"] as const;

export type Role = (typeof ROLES)[number];

/** Roles a person may select at registration. ADMIN is never self-assignable. */
export const SIGNUP_ROLES: readonly Role[] = ["CARGO_OWNER", "CLEARING_AGENT", "DRIVER"];

/** Roles that book transport and pay the driver. */
export const CUSTOMER_ROLES: readonly Role[] = ["CARGO_OWNER", "CLEARING_AGENT"];

export const ROLE_LABEL: Record<Role, string> = {
  CARGO_OWNER: "Cargo Owner",
  CLEARING_AGENT: "Clearing Agent",
  DRIVER: "Driver",
  ADMIN: "Administrator",
};

export const ROLE_BLURB: Record<Role, string> = {
  CARGO_OWNER: "Consignee or importer. Book a truck for your goods and follow the trip.",
  CLEARING_AGENT: "Handle clearance, request verified trucks and monitor trips.",
  DRIVER: "Set your price for jobs, run trips and confirm delivery.",
  ADMIN: "Platform operator.",
};

export type AccountStatus = "PENDING" | "APPROVED" | "REJECTED" | "SUSPENDED" | "BLOCKED";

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

/** URL prefix of the booking screens for a customer role. */
export function customerBase(role: string | null | undefined): "/app/owner" | "/app/agent" {
  return role === "CARGO_OWNER" ? "/app/owner" : "/app/agent";
}

/** Home route for any role string, including ones this app does not know. */
export function roleHome(role: string | null | undefined): string {
  return (role && ROLE_HOME[role as Role]) || "/app/account-status";
}

export const ACCOUNT_STATUS_MESSAGE: Record<Exclude<AccountStatus, "APPROVED">, string> = {
  PENDING:
    "Your account is under verification. You will receive a notification once your account has been reviewed.",
  REJECTED:
    "Your verification was not approved. Please review the reason and resubmit the required information if permitted.",
  SUSPENDED: "Your account is temporarily suspended. Please contact platform support for assistance.",
  BLOCKED:
    "Your account has been blocked from using this platform. Please contact platform support if you believe this was an error.",
};
