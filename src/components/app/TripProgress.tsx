import { Check } from "lucide-react";

import { cn } from "@/lib/utils";

const STAGES = [
  { label: "Driver booked", statuses: ["ASSIGNED", "DRIVER_ACCEPTED"] },
  { label: "At pickup", statuses: ["DRIVER_ARRIVED", "LOADING"] },
  { label: "Loaded", statuses: ["LOADED"] },
  { label: "On the road", statuses: ["IN_TRANSIT"] },
  { label: "Arrived", statuses: ["ARRIVED_DESTINATION"] },
  { label: "Delivered", statuses: ["DELIVERY_CONFIRMED", "COMPLETED"] },
];

/** Origin to destination in six steps. */
export function TripProgress({ status, className }: { status: string; className?: string }) {
  const current = STAGES.findIndex((s) => s.statuses.includes(status));
  if (current < 0) return null;
  const finished = current === STAGES.length - 1;

  return (
    <ol className={cn("flex", className)} aria-label="Trip progress">
      {STAGES.map((stage, index) => {
        const done = index < current || finished;
        const active = index === current && !finished;
        return (
          <li key={stage.label} className="relative flex min-w-0 flex-1 flex-col items-center" aria-current={active ? "step" : undefined}>
            {index > 0 ? (
              <span
                className={cn("absolute right-1/2 top-3 h-0.5 w-full", index <= current ? "bg-primary" : "bg-border")}
                aria-hidden
              />
            ) : null}
            <span
              className={cn(
                "relative z-10 flex h-6 w-6 items-center justify-center rounded-full border-2",
                done ? "border-primary bg-primary text-primary-foreground" : active ? "border-accent bg-accent" : "border-border bg-card",
              )}
              aria-hidden
            >
              {done ? <Check className="h-3.5 w-3.5" strokeWidth={3} /> : active ? <span className="h-2 w-2 rounded-full bg-white" /> : null}
            </span>
            <span
              className={cn(
                "mt-2 px-0.5 text-center text-[11px] leading-tight sm:text-xs",
                active ? "font-bold text-foreground" : done ? "font-medium" : "text-muted-foreground",
              )}
            >
              {stage.label}
            </span>
          </li>
        );
      })}
    </ol>
  );
}
