import { CheckCircle2, Loader2, XCircle } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "react-router-dom";

import { Seo } from "@/components/Seo";
import { Button } from "@/components/ui/button";
import { checkTruck } from "@/hooks/use-trip-money";
import { describeError } from "@/lib/errors";

/** Opens when someone scans the QR code on a driver's phone: is this the right truck for the job? */
export default function TruckCheck() {
  const { code = "" } = useParams();
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ["check-truck", code],
    queryFn: () => checkTruck(code),
    retry: false,
    refetchOnWindowFocus: false,
  });

  return (
    <div className="mx-auto w-full max-w-md animate-fade">
      <Seo title="Check a truck · PortBackhaul" description="Check a driver's QR code." path="/app/check-truck" noIndex />
      <section className="panel space-y-5 p-6 text-center">
        {isLoading ? (
          <p className="flex items-center justify-center gap-2 py-8 text-sm text-muted-foreground" role="status">
            <Loader2 className="h-5 w-5 animate-spin" aria-hidden /> Checking the truck…
          </p>
        ) : data ? (
          <>
            {data.can_load ? (
              <CheckCircle2 className="mx-auto h-14 w-14 text-status-verified" aria-hidden />
            ) : (
              <XCircle className="mx-auto h-14 w-14 text-status-danger" aria-hidden />
            )}
            <div>
              <h1 className="text-xl font-extrabold">{data.can_load ? "This is the right truck" : "Do not load this truck"}</h1>
              <p className="mt-1 text-sm text-muted-foreground">
                {data.can_load
                  ? "Check that the number plate and the driver match the details below."
                  : "This job is already loaded, finished or cancelled."}
              </p>
            </div>
            <dl className="space-y-2 rounded-lg border border-border p-4 text-left text-sm">
              {[
                ["Job", data.trip_ref],
                ["Number plate", data.registration_no],
                ["Driver", data.driver_name],
                ["From", data.pickup],
                ["To", data.destination],
              ].map(([label, value]) => (
                <div key={label} className="flex justify-between gap-4">
                  <dt className="text-muted-foreground">{label}</dt>
                  <dd className="text-right font-semibold">{value ?? "Not given"}</dd>
                </div>
              ))}
            </dl>
            <Button asChild className="w-full">
              <Link to={`/app/trips/${data.trip_id}`}>Open this job</Link>
            </Button>
          </>
        ) : (
          <>
            <XCircle className="mx-auto h-14 w-14 text-status-danger" aria-hidden />
            <div role="alert">
              <h1 className="text-xl font-extrabold">Truck not confirmed</h1>
              <p className="mt-1 text-sm text-muted-foreground">{describeError(error)}</p>
            </div>
            <Button variant="outline" className="w-full" onClick={() => void refetch()}>
              Check again
            </Button>
          </>
        )}
      </section>
    </div>
  );
}
