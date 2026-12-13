"use client";

import { useQuery } from "@tanstack/react-query";
import { DigestCard } from "@/components/home/digest-card";
import { KeptCard } from "@/components/home/kept-card";
import { NextThirtyDays } from "@/components/home/next-thirty-days";
import { ReviewCard } from "@/components/home/review-card";
import { SpokenFor } from "@/components/home/spoken-for";
import { Summaries } from "@/components/home/summaries";
import { basedOn, Sum } from "@/components/home/sum";
import { cx, Failed, Loading, PrimaryLink } from "@/components/ui";
import { api, errorMessage, keys } from "@/lib/api";
import { fullDate, headlineText, money } from "@/lib/format";

const HEADLINE =
  "m-0 max-w-[15em] font-display text-[clamp(34px,5vw,60px)] leading-[1.04] font-semibold tracking-[-0.025em]";

export default function HomePage() {
  const cashFlow = useQuery({ queryKey: keys.cashFlow, queryFn: api.cashFlow.get });
  const recurring = useQuery({ queryKey: keys.recurring, queryFn: api.recurring.list });

  if (cashFlow.isPending) return <Loading what="your accounts" />;
  if (cashFlow.isError)
    return <Failed message={errorMessage(cashFlow.error)} retry={() => void cashFlow.refetch()} />;

  const { projection, pace } = cashFlow.data;
  const waiting = (recurring.data?.series ?? []).filter((s) => s.needsReview);
  const short =
    projection.headline.state === "short" || projection.headline.state === "short_unless_set_aside";

  if (projection.headline.state === "no_accounts") {
    return (
      <header className="flex flex-col gap-5 py-2">
        <p className="m-0 text-muted">{fullDate(projection.today)}</p>
        <h1 className={HEADLINE}>Add an account to see where you stand.</h1>
        <p className="m-0 max-w-[60ch] text-muted">
          Connect your bank, or add an account and import a statement from it. Warren finds your
          pay, rent and bills on its own, and shows whether your money lasts until payday.
        </p>
        <PrimaryLink href="/accounts" className="self-start">
          Add an account
        </PrimaryLink>
      </header>
    );
  }

  if (projection.headline.state === "needs_history") {
    // Warren knows of no bill yet, so the chart, what is spoken for and spare would all
    // claim more than it knows. A yes in the review card counts a bill and ends this.
    return (
      <>
        <header className="flex flex-col gap-[22px] pt-2 pb-3">
          <p className="m-0 text-muted">{fullDate(projection.today)}</p>
          <h1 className={HEADLINE}>
            {headlineText(projection.headline, projection.horizonReason, projection.today)}
          </h1>
          <Sum data={cashFlow.data} />
          <p className="m-0 max-w-[60ch] text-muted">
            Import the last three months from your bank, or connect it, and Warren will find your
            pay, rent and bills on its own.
          </p>
          <PrimaryLink href="/accounts" className="self-start">
            Import or connect
          </PrimaryLink>
        </header>
        <ReviewCard waiting={waiting} />
      </>
    );
  }

  return (
    <>
      <header className="flex flex-col gap-[22px] pt-2 pb-3">
        <p className="m-0 text-muted">{fullDate(projection.today)}</p>
        <h1 className={cx(HEADLINE, short && "text-shortfall")}>
          {headlineText(projection.headline, projection.horizonReason, projection.today)}
        </h1>
        <Sum data={cashFlow.data} />
        <div className="flex max-w-[60ch] flex-col gap-1.5 text-muted">
          <p className="m-0">{basedOn(projection.chargesCounted, projection.awaitingReview)}</p>
          {pace ? (
            <p className="n m-0">
              By this point in a pay period you have usually spent {money(pace.usual)} day to day.
              This period: {money(pace.current)}.
            </p>
          ) : null}
        </div>
      </header>

      <NextThirtyDays projection={projection} />

      <div className="flex flex-wrap items-start gap-6">
        <KeptCard />
        <DigestCard today={projection.today} waiting={waiting} />
      </div>

      <ReviewCard waiting={waiting} />
      <SpokenFor projection={projection} />
      <Summaries />
    </>
  );
}
