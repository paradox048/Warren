"use client";

import {
  DataSection,
  DeleteSection,
  DevicesSection,
  EmailWarningsSection,
  PasswordSection,
  SecurityLogSection,
  TwoStepSection,
} from "@/components/account/settings-sections";
import { useQuery } from "@tanstack/react-query";
import { currentAccount } from "@/components/account/auth-client";
import { settingsKeys } from "@/components/account/settings-data";
import { PageTitle } from "@/components/ui";

/** The page opens with what is true about signing in, the way Home opens with money. */
function headline(twoStep: boolean | undefined): string {
  if (twoStep === undefined) return "Settings";
  return twoStep
    ? "Signing in needs your password and a code."
    : "Signing in needs only your password.";
}

export default function SettingsPage() {
  // The same query the two-step card reads, so the two never disagree.
  const account = useQuery({
    queryKey: settingsKeys.account,
    queryFn: async () => {
      const result = await currentAccount();
      if (result.kind === "failed") throw new Error(result.message);
      return result.value;
    },
  });
  const twoStep = account.data ? account.data.user.twoFactorEnabled === true : undefined;
  return (
    <>
      <header className="flex flex-col gap-3 pt-2 pb-1">
        <p className="m-0 text-muted">Settings</p>
        <PageTitle>{headline(twoStep)}</PageTitle>
        {twoStep === false ? (
          <p className="m-0 max-w-[60ch] text-muted">
            Anyone who learns your password can see every balance. Two-step sign-in also asks for a
            code from your phone.
          </p>
        ) : null}
      </header>
      <PasswordSection />
      <TwoStepSection />
      <EmailWarningsSection />
      <DevicesSection />
      <SecurityLogSection />
      <DataSection />
      <DeleteSection />
    </>
  );
}
