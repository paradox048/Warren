import { Suspense } from "react";
import { AuthFrame } from "@/components/account/form-parts";
import { Loading } from "@/components/ui";
import { ResetPasswordForm } from "./form";

export const metadata = { title: "Choose a new password" };

export default function ResetPasswordPage() {
  // The token is in the address, which is known only in the browser.
  return (
    <Suspense
      fallback={
        <AuthFrame title="Choose a new password">
          <Loading what="the form" />
        </AuthFrame>
      }
    >
      <ResetPasswordForm />
    </Suspense>
  );
}
