"use client";

import {
  DataSection,
  DeleteSection,
  DevicesSection,
  PasswordSection,
  SecurityLogSection,
  TwoStepSection,
} from "@/components/account/settings-sections";
import { PageTitle } from "@/components/ui";

export default function SettingsPage() {
  return (
    <>
      <header className="flex flex-col gap-3 pt-2 pb-1">
        <p className="m-0 text-muted">Your sign-in, your devices and your data</p>
        <PageTitle>Settings</PageTitle>
      </header>
      <PasswordSection />
      <TwoStepSection />
      <DevicesSection />
      <SecurityLogSection />
      <DataSection />
      <DeleteSection />
    </>
  );
}
