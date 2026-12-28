/** One place for asking a phone or computer where it is. */

export type LocationAccess = "granted" | "denied" | "prompt" | "unsupported";

export interface DevicePosition {
  lat: number;
  lng: number;
  /** How far off the position may be, in metres. */
  accuracy: number;
}

export async function locationAccess(): Promise<LocationAccess> {
  // Browsers only offer location on secure (https) pages and on localhost.
  if (!("geolocation" in navigator) || !window.isSecureContext) return "unsupported";
  try {
    return (await navigator.permissions.query({ name: "geolocation" })).state;
  } catch {
    return "prompt"; // Older phones can't say. Asking is the only way to know.
  }
}

/** The first call shows the browser's own "Allow location" question. */
export function currentPosition(): Promise<DevicePosition> {
  return new Promise((resolve, reject) => {
    if (!("geolocation" in navigator) || !window.isSecureContext) {
      reject(new Error("LOCATION_UNSUPPORTED"));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => resolve({ lat: coords.latitude, lng: coords.longitude, accuracy: coords.accuracy }),
      (error) => reject(new Error(error.code === error.PERMISSION_DENIED ? "LOCATION_BLOCKED" : "LOCATION_NOT_FOUND")),
      { enableHighAccuracy: true, maximumAge: 10_000, timeout: 20_000 },
    );
  });
}
