import { supabase } from "@/integrations/supabase/client";
import { describeError } from "@/lib/errors";

/**
 * Calls a database function that is not in the generated types yet (added by
 * supabase/migrations/20261220120000_cargo_owner_quotes_incidents.sql).
 * Throws a readable error.
 */
export async function callRpc<T>(fn: string, args: Record<string, unknown> = {}): Promise<T> {
  const loose = supabase.rpc.bind(supabase) as unknown as (
    name: string,
    params: Record<string, unknown>,
  ) => Promise<{ data: unknown; error: { message: string } | null }>;
  const { data, error } = await loose(fn, args);
  if (error) {
    if (/Could not find the function|schema cache/i.test(error.message)) {
      throw new Error("This feature needs a database update. Ask the administrator to run the latest SQL migration.");
    }
    throw new Error(describeError(error));
  }
  return data as T;
}

/**
 * Reads the error code an edge function sent back. supabase-js puts the raw
 * Response on `error.context`; the useful text is in its JSON body.
 */
export async function functionErrorDetail(error: { message: string }): Promise<string> {
  const context = (error as { context?: Response }).context;
  if (context && typeof context.text === "function") {
    try {
      const body = await context.clone().text();
      try {
        const parsed = JSON.parse(body) as { error?: string; message?: string };
        return parsed.error ?? parsed.message ?? body;
      } catch {
        return body || error.message;
      }
    } catch {
      /* body already read: fall back */
    }
  }
  return error.message;
}
