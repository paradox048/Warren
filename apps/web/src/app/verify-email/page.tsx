import { Suspense } from "react";
import { AuthFrame } from "@/components/account/form-parts";
import { Loading } from "@/components/ui";
import { VerifyEmail } from "./verify";

export const metadata = { title: "Confirm your email address" };

export default function VerifyEmailPage() {
  // The token is in the address, which is known only in the browser.
  return (
    <Suspense
      fallback={
        <AuthFrame title="Confirming your address">
          <Loading what="your link" />
        </AuthFrame>
      }
    >
      <VerifyEmail />
    </Suspense>
  );
}
