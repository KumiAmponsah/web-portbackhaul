import { MapPin } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";

const CARGO_CATEGORIES = [
  { value: "GENERAL", label: "General cargo" },
  { value: "CONTAINERISED", label: "Containerised goods" },
  { value: "BULK", label: "Bulk cargo (cement, grain, etc.)" },
  { value: "REFRIGERATED", label: "Refrigerated goods" },
  { value: "HAZARDOUS", label: "Hazardous materials" },
  { value: "LIQUID", label: "Liquid cargo (fuel, water, etc.)" },
  { value: "VEHICLE", label: "Vehicles" },
] as const;

export function CargoTypeSelect({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor="cargo-type">Cargo type</Label>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger id="cargo-type">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {CARGO_CATEGORIES.map((c) => (
            <SelectItem key={c.value} value={c.value}>
              {c.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

export function PlaceField({
  id,
  label,
  value,
  onChange,
  picked,
  onPick,
  placeholder,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  picked: boolean;
  onPick: () => void;
  placeholder: string;
}) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <div className="flex gap-2">
        <Input id={id} value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} />
        <Button type="button" variant="outline" onClick={onPick} className="shrink-0">
          <MapPin className={cn("mr-1.5 h-4 w-4", picked ? "text-emerald-600" : "")} aria-hidden />
          {picked ? "On map" : "Pick on map"}
        </Button>
      </div>
    </div>
  );
}
