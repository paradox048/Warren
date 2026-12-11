"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { verifyEmail } from "@/components/account/auth-client";
import { AuthFrame, Done, FormError } from "@/components/account/form-parts";
import { useLinkToken } from "@/components/account/use-link-token";

export function VerifyEmail() {
  const token = useLinkToken();
  // Runs once per token: the link works only once, so it is never asked again by itself.
  const result = useQuery({
    queryKey: ["verify-email", token],
    queryFn: () => verifyEmail(token ?? ""),
    enabled: token !== null,
    staleTime: Infinity,
    retry: false,
    refetchOnWindowFocus: false,
  });

  if (token === null) {
    return (
      <AuthFrame title="That link is not complete">
        <p className="m-0">
          The address is missing part of the link from the email. Open the link again, or sign in to
          be sent a new one.
        </p>
        <Link href="/sign-in" className="font-semibold">
          Go to sign in
        </Link>
      </AuthFrame>
    );
  }
  if (result.isPending) {
    return (
      <AuthFrame title="Confirming your address">
        <p role="status" className="m-0 text-muted">
          One moment…
        </p>
      </AuthFrame>
    );
  }
  if (result.isError || result.data.kind === "failed") {
    return (
      <AuthFrame title="That link did not work">
        <FormError
          message={
            result.data?.kind === "failed"
              ? result.data.message
              : "Warren could not reach the server. Check your connection and try again."
          }
        />
        <p className="m-0">
          Signing in with your email and password sends a fresh link to an address that is not
          confirmed yet.
        </p>
        <Link href="/sign-in" className="font-semibold">
          Go to sign in
        </Link>
      </AuthFrame>
    );
  }
  return (
    <AuthFrame title="Address confirmed">
      <Done>Your email address is confirmed. You can sign in now.</Done>
      <Link href="/sign-in" className="font-semibold">
        Sign in
      </Link>
    </AuthFrame>
  );
}
