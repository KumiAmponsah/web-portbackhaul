import { Loader2, MapPin } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";

import { useLocationSharing } from "@/components/app/LocationSharing";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useAuth } from "@/hooks/use-auth";
import { describeError, errorCode } from "@/lib/errors";
import { currentPosition, locationAccess, type LocationAccess } from "@/lib/location";

const LATER_KEY = "pb-location-later";
const ALLOWED_KEY = "pb-location-allowed";

/**
 * Asks every signed-in person, on every device, to allow location. "Not now"
 * is respected until the app is opened again. If location was blocked, only
 * the phone's own settings can turn it back on, so it says how.
 */
export function LocationPermission() {
  const { profile } = useAuth();
  const onTrip = Boolean(useLocationSharing()?.tripId);
  const [access, setAccess] = useState<LocationAccess | null>(null);
  const [later, setLater] = useState(() => sessionStorage.getItem(LATER_KEY) === "1");
  const [asking, setAsking] = useState(false);

  useEffect(() => {
    let active = true;
    const read = () =>
      void locationAccess().then((state) => {
        if (active) setAccess(state === "prompt" && localStorage.getItem(ALLOWED_KEY) === "1" ? "granted" : state);
      });
    read();
    // Back from the phone's settings: look again.
    document.addEventListener("visibilitychange", read);
    return () => {
      active = false;
      document.removeEventListener("visibilitychange", read);
    };
  }, []);

  // A driver on a trip is asked by the trip itself.
  if (!profile || onTrip || later || (access !== "prompt" && access !== "denied")) return null;

  function notNow() {
    sessionStorage.setItem(LATER_KEY, "1");
    setLater(true);
  }

  async function allow() {
    setAsking(true);
    try {
      await currentPosition();
      localStorage.setItem(ALLOWED_KEY, "1");
      setAccess("granted");
      toast.success("Location is on for this device.");
    } catch (error) {
      localStorage.removeItem(ALLOWED_KEY);
      if (errorCode(error) === "LOCATION_BLOCKED") setAccess("denied");
      else {
        toast.error(describeError(error));
        notNow();
      }
    } finally {
      setAsking(false);
    }
  }

  const blocked = access === "denied";
  return (
    <Dialog open onOpenChange={(open) => !open && !asking && notNow()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <MapPin className="h-5 w-5 text-primary" aria-hidden />
            {blocked ? "Location is blocked on this device" : "Allow location on this device"}
          </DialogTitle>
          <DialogDescription>
            {profile.role === "DRIVER"
              ? "The clearing agent and the cargo owner follow the truck while you are on a trip. Your location is not shared at other times."
              : "This lets you see where you are on the map and use it as a pickup point or destination. Your location is not shared with other users unless you choose it for a job."}
          </DialogDescription>
        </DialogHeader>
        {blocked ? (
          <ol className="list-decimal space-y-1.5 pl-5 text-sm">
            <li>Tap the lock or settings icon beside the web address.</li>
            <li>
              Open <span className="font-semibold">Permissions</span> or <span className="font-semibold">Site settings</span>, then allow{" "}
              <span className="font-semibold">Location</span>.
            </li>
            <li>Check that location is also on in your phone's settings, then reload this page.</li>
          </ol>
        ) : null}
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={notNow} disabled={asking}>
            {blocked ? "Close" : "Not now"}
          </Button>
          {blocked ? (
            <Button onClick={() => window.location.reload()}>Reload the page</Button>
          ) : (
            <Button onClick={() => void allow()} disabled={asking}>
              {asking ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden /> : null}
              {asking ? "Waiting for your answer…" : "Allow location"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
