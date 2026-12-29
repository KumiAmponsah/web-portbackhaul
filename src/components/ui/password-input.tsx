import { Eye, EyeOff } from "lucide-react";
import { useState, type ComponentPropsWithRef } from "react";

import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

/** A password box with an eye button that shows or hides what was typed. */
export function PasswordInput({ className, ...props }: Omit<ComponentPropsWithRef<"input">, "type">) {
  const [visible, setVisible] = useState(false);
  const Icon = visible ? EyeOff : Eye;
  return (
    <div className="relative">
      {/* Edge draws its own eye, which would sit beside ours. */}
      <Input {...props} type={visible ? "text" : "password"} className={cn("pr-11 [&::-ms-reveal]:hidden", className)} />
      <button
        type="button"
        onClick={() => setVisible((v) => !v)}
        aria-label={visible ? "Hide password" : "Show password"}
        className="absolute inset-y-0 right-0 flex w-11 items-center justify-center rounded-md text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <Icon className="h-4 w-4" aria-hidden />
      </button>
    </div>
  );
}
