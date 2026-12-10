"use client";

import { useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { errorMessage } from "@/lib/api";
import { finishBrokerage } from "@/lib/connect";
import { PageTitle } from "./ui";

export function BrokerageReturn() {
  const params = useSearchParams();
  const router = useRouter();
  const queryClient = useQueryClient();
  const started = useRef(false);
  const [problem, setProblem] = useState("");
  const status = params.get("status");
  const authorizationId = params.get("connection_id") ?? params.get("authorizationId");

  useEffect(() => {
    if (started.current || status !== "SUCCESS" || !authorizationId) return;
    started.current = true;
    finishBrokerage(authorizationId).then(
      async () => {
        await queryClient.invalidateQueries();
        router.replace("/accounts");
      },
      (error: unknown) => setProblem(errorMessage(error)),
    );
  }, [status, authorizationId, queryClient, router]);

  const finishing = status === "SUCCESS" && authorizationId && !problem;
  return (
    <header className="flex flex-col gap-4 pt-2">
      <PageTitle>
        {finishing
          ? "Finishing your brokerage connection…"
          : status === "ABANDONED"
            ? "You left the brokerage sign-in before it finished."
            : "The brokerage connection did not finish."}
      </PageTitle>
      {problem ? (
        <p role="alert" className="m-0 font-semibold text-shortfall">
          {problem}
        </p>
      ) : null}
      {finishing ? (
        <p role="status" className="m-0 text-muted">
          This takes a few seconds.
        </p>
      ) : (
        <>
          <p className="m-0 text-muted">
            {problem
              ? "Check Accounts before trying again: the connection may already be there."
              : "Nothing was connected and nothing was changed. You can try again from Accounts, or import a statement there instead."}
          </p>
          <Link
            href="/accounts#connections"
            className="inline-flex min-h-11 items-center self-start font-semibold"
          >
            Back to Accounts
          </Link>
        </>
      )}
    </header>
  );
}
