import { Loader2 } from "lucide-react";
import { useState, type FormEvent } from "react";
import { Link, Navigate, useLocation, useNavigate } from "react-router-dom";
import { toast } from "sonner";

import { Logo } from "@/components/Logo";
import { Seo } from "@/components/Seo";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PasswordInput } from "@/components/ui/password-input";
import { useAuth } from "@/hooks/use-auth";
import { describeError } from "@/lib/errors";
import { ROLE_HOME } from "@/lib/roles";

import { AuthPanel } from "./AuthPanel";

export default function Login() {
  const { signIn, session, profile, isEmailVerified } = useAuth();
  const navigate = useNavigate();
  // Someone who scanned a driver's QR code while signed out goes back to that check.
  const from = (useLocation().state as { from?: string } | null)?.from;
  const returnTo = from?.startsWith("/app/check-truck/") ? from : null;
  const [email, setEmail] = useState<string>("");
  const [password, setPassword] = useState<string>("");
  const [busy, setBusy] = useState<boolean>(false);

  // If there is an active session, handle the redirects safely
  if (session) {
    if (!isEmailVerified) return <Navigate to="/verify-email" replace />;
    
    // If we have a session but the profile hasn't loaded yet, show a spinner
    if (!profile) {
      return (
        <div className="flex h-screen items-center justify-center">
          <Loader2 className="h-8 w-8 animate-spin text-primary" />
        </div>
      );
    }
    
    // Only redirect if we have a valid role
    if (profile.role && ROLE_HOME[profile.role]) {
      return <Navigate to={returnTo ?? ROLE_HOME[profile.role]} replace />;
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    try {
      await signIn(email.trim(), password);
      toast.success("Signed in");
      // Let the app router handle the redirect based on the newly loaded profile
      navigate(returnTo ?? "/app", { replace: true });
    } catch (error) {
      toast.error(describeError(error, "Could not sign in."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthPanel>
      <Seo
        title="Sign in · PortBackhaul"
        description="Sign in to your PortBackhaul account to manage shipments, trucks and trips."
        path="/login"
        noIndex
      />

      <Link to="/" className="mb-8 inline-block" aria-label="PortBackhaul home">
        <Logo />
      </Link>

      <h1 className="text-2xl font-extrabold tracking-tight">Sign in</h1>
      <p className="mt-2 text-sm text-muted-foreground">
        Access your shipments, trips and payments.
      </p>

      <form onSubmit={handleSubmit} className="mt-7 space-y-4">
        <div className="space-y-1.5">
          <Label htmlFor="email">Email address</Label>
          <Input
            id="email"
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@company.com"
          />
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <Label htmlFor="password">Password</Label>
            <Link to="/forgot-password" className="text-xs font-medium text-primary hover:underline">
              Forgot password?
            </Link>
          </div>
          <PasswordInput
            id="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </div>

        <Button type="submit" className="w-full" disabled={busy}>
          {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
          Sign in
        </Button>
      </form>

      <p className="mt-6 text-sm text-muted-foreground">
        New to PortBackhaul?{" "}
        <Link to="/register" className="font-semibold text-primary hover:underline">
          Create an account
        </Link>
      </p>
    </AuthPanel>
  );
}