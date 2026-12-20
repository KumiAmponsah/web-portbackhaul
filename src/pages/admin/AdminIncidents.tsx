import { AlertTriangle, Loader2 } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";

import { IncidentList } from "@/components/app/TripIncidents";
import { EmptyState } from "@/components/EmptyState";
import { PageHeader } from "@/components/PageHeader";
import { QueryErrorState } from "@/components/QueryErrorState";
import { Seo } from "@/components/Seo";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hooks/use-auth";
import { useAllIncidents } from "@/hooks/use-transport";

/** Every truck problem drivers reported, so the team can follow up and spot diverted cargo. */
export default function AdminIncidents() {
  const { hasPermission } = useAuth();
  const { data, isLoading, isError, error, refetch } = useAllIncidents(hasPermission("ADMIN_VIEW"));
  const [showSolved, setShowSolved] = useState(false);
  const all = data ?? [];
  const open = all.filter((i) => i.status !== "RESOLVED");
  const shown = showSolved ? all : open;

  return (
    <div className="mx-auto w-full max-w-[1100px] animate-fade space-y-6">
      <Seo title="Truck problems · PortBackhaul Admin" description="Problems reported by drivers." path="/admin/incidents" noIndex />
      <PageHeader
        eyebrow="Admin Dashboard"
        title="Truck problems"
        subtitle={`${open.length} open. Drivers report breakdowns, checkpoints and route changes here.`}
        actions={
          <Button variant="outline" size="sm" onClick={() => setShowSolved((v) => !v)}>
            {showSolved ? "Hide solved" : "Show solved too"}
          </Button>
        }
      />
      <div className="panel p-6">
        {isError ? (
          <QueryErrorState error={error} onRetry={() => void refetch()} subject="truck problems" compact />
        ) : isLoading ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading…
          </p>
        ) : shown.length === 0 ? (
          <EmptyState icon={AlertTriangle} title="No open problems" description="Reports from drivers appear here straight away." />
        ) : (
          <>
            <IncidentList incidents={shown} canAcknowledge canResolve showTrip />
            <p className="mt-4 text-xs text-muted-foreground">
              Open a trip from <Link to="/admin/trips" className="text-primary hover:underline">Trips</Link> to see its map and
              contacts.
            </p>
          </>
        )}
      </div>
    </div>
  );
}
