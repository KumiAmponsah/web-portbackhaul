import {
  Bell,
  CheckCircle2,
  CircleDollarSign,
  ClipboardList,
  FileText,
  Loader2,
  MapPin,
  PlusCircle,
  Send,
  Smartphone,
  Tag,
  Truck,
  Users,
  type LucideIcon,
} from "lucide-react";
import { Navigate, Outlet } from "react-router-dom";

import { AppShell, type NavItem } from "@/components/app/AppShell";
import { LocationSharingProvider } from "@/components/app/LocationSharing";
import { useAuth } from "@/hooks/use-auth";
import { ROLE_LABEL, roleHome, type Role } from "@/lib/roles";

const NAV_BY_ROLE: Record<Role, NavItem[]> = {
  CARGO_OWNER: [
    { to: "/app/owner", label: "Track My Cargo", icon: MapPin, end: true },
    { to: "/app/owner/send-cargo", label: "Send to My Agent", icon: Send },
    { to: "/app/owner/completed", label: "Completed", icon: CheckCircle2 },
    { to: "/app/notifications", label: "Notifications", icon: Bell },
  ],
  CLEARING_AGENT: [
    { to: "/app/agent/trips", label: "Active Trips", icon: MapPin },
    { to: "/app/agent/new-cargo", label: "New Cargo", icon: FileText },
    { to: "/app/agent/book", label: "Request a Truck", icon: PlusCircle },
    { to: "/app/agent/requests", label: "Requests & Prices", icon: Tag },
    { to: "/app/agent/available-trucks", label: "Available Trucks", icon: Users },
    { to: "/app/agent/completed", label: "Completed", icon: CheckCircle2 },
    { to: "/app/notifications", label: "Notifications", icon: Bell },
  ],
  DRIVER: [
    { to: "/app/driver", label: "My Jobs", icon: Truck, end: true },
    { to: "/app/driver/truck", label: "My Truck", icon: ClipboardList },
    { to: "/app/driver/trips", label: "My Trips", icon: MapPin },
    { to: "/app/driver/earnings", label: "Earnings", icon: CircleDollarSign },
    { to: "/app/driver/mobile-money", label: "Mobile Money", icon: Smartphone },
    { to: "/app/notifications", label: "Notifications", icon: Bell },
  ],
  ADMIN: [{ to: "/admin", label: "Admin Dashboard", icon: ClipboardList }],
};

/** Role-aware application shell shared by every authenticated non-admin screen. */
export function AppLayout() {
  const { profile } = useAuth();
  
  // 1. Show a spinner if the profile hasn't loaded yet
  if (!profile) {
    return (
      <div className="flex h-screen w-full items-center justify-center bg-background">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    );
  }

  // 2. Safety check: Fallback if the role is missing from our NAV map
  const navItems = NAV_BY_ROLE[profile.role] ?? [];
  const roleLabel = ROLE_LABEL[profile.role] ?? "Dashboard";

  return (
    <LocationSharingProvider>
      <AppShell nav={navItems} sectionLabel={roleLabel}>
        <Outlet />
      </AppShell>
    </LocationSharingProvider>
  );
}

/** /app redirects each role to its own home screen. */
export function AppIndexRedirect() {
  const { profile } = useAuth();
  
  if (!profile) {
    return (
      <div className="flex h-screen w-full items-center justify-center bg-background">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    );
  }
  
  if (profile.account_status !== "APPROVED") {
    return <Navigate to="/app/account-status" replace />;
  }
  
  // Safety check for the home route
  const homeRoute = roleHome(profile.role);
  return <Navigate to={homeRoute} replace />;
}

export type { LucideIcon };