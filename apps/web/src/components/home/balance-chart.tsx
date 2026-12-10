import { buildChart, FLOW_HALF, VIEW_HEIGHT, VIEW_WIDTH, type ChartInput } from "@/lib/chart";
import { money } from "@/lib/format";
import { cx } from "../ui";

const FLOW_FILL = { in: "bg-income", out: "bg-ink", mine: "bg-accent" } as const;

/**
 * The 30-day chart (spec 14.9): a balance line that fills the plot, a single marker at
 * the lowest point, pay as dashed lines, and money in and out as bars underneath.
 *
 * The line draws every expected deposit, one that is due and has not arrived included
 * (spec 13.8). `countsUnposted` says the line holds such a deposit, so the marker and the
 * description say what the lowest point rests on.
 */
export function BalanceChart({
  input,
  countsUnposted = false,
}: {
  input: ChartInput;
  countsUnposted?: boolean;
}) {
  const chart = buildChart(input);
  const { low } = chart;
  const resting = countsUnposted ? " if what is due arrives" : "";
  const summary = `Projected balance for the next 30 days. Lowest point ${money(low.balance)}${resting}.`;

  return (
    <>
      <div className="grid grid-cols-[minmax(0,1fr)_46px] gap-x-2.5 gap-y-2">
        <div className="n relative h-[22px] text-[13px] whitespace-nowrap">
          {chart.labels.map((label) => (
            <span
              key={label.left + label.text}
              className={cx(
                "absolute",
                label.tone === "in" ? "font-semibold text-income" : "text-muted max-sm:hidden",
              )}
              style={{ left: label.left }}
            >
              {label.text}
            </span>
          ))}
        </div>
        <span />

        <div className="relative h-[200px]">
          <svg
            viewBox={`0 0 ${VIEW_WIDTH} ${VIEW_HEIGHT}`}
            preserveAspectRatio="none"
            role="img"
            aria-label={summary}
            className="absolute inset-0 h-full w-full overflow-visible"
          >
            <path
              d={chart.gridlines.map((g) => `M0,${g.y} H${VIEW_WIDTH}`).join(" ")}
              className="fill-none stroke-line"
              strokeWidth={1}
              vectorEffect="non-scaling-stroke"
            />
            <path d={chart.area} className="fill-accent opacity-[0.12]" />
            {chart.payLines.length > 0 ? (
              <path
                d={chart.payLines.map((x) => `M${x},0 V180`).join(" ")}
                className="fill-none stroke-income"
                strokeWidth={1.5}
                strokeDasharray="4 4"
                vectorEffect="non-scaling-stroke"
              />
            ) : null}
            <path
              d={`M0,180 H${VIEW_WIDTH}`}
              className="fill-none stroke-[#A9B1C4]"
              strokeWidth={1}
              vectorEffect="non-scaling-stroke"
            />
            <path
              d={chart.line}
              className="fill-none stroke-accent"
              strokeWidth={2.5}
              strokeLinejoin="round"
              strokeLinecap="round"
              vectorEffect="non-scaling-stroke"
            />
          </svg>
          <span
            aria-hidden="true"
            className={cx(
              "absolute -mt-[5px] -ml-[5px] h-2.5 w-2.5 rounded-full ring-[3px] ring-surface",
              low.short ? "bg-shortfall" : "bg-accent",
            )}
            style={{ left: low.left, top: low.top }}
          />
          <span
            className={cx(
              "n absolute text-[13px] font-semibold whitespace-nowrap",
              low.short ? "text-shortfall" : "text-ink",
            )}
            style={{
              left: low.left,
              top: low.top,
              margin: low.short ? "-30px 0 0 8px" : "14px 0 0 -4px",
              transform: low.day > 20 ? "translateX(-100%)" : undefined,
            }}
          >
            {low.short ? `Short by ${money(-low.balance)}` : `Lowest: ${money(low.balance)}`}
            {resting}
          </span>
        </div>
        <div aria-hidden="true" className="n relative h-[200px] text-xs text-muted">
          {chart.gridlines.map((g) => (
            <span key={g.value} className="absolute left-0 -translate-y-1/2" style={{ top: g.top }}>
              {g.label}
            </span>
          ))}
          <span className="absolute left-0 -translate-y-1/2" style={{ top: chart.zeroTop }}>
            $0
          </span>
        </div>

        <ul
          aria-label="Money in and out on each day"
          className="relative m-0 list-none p-0"
          style={{ height: FLOW_HALF * 2 }}
        >
          <li
            aria-hidden="true"
            className="absolute inset-x-0 h-px bg-track"
            style={{ top: FLOW_HALF }}
          />
          {chart.flows.map((flow) => (
            <li
              key={flow.left + flow.tone}
              title={flow.label}
              className={cx("absolute -ml-[3px] w-1.5 rounded-[2px]", FLOW_FILL[flow.tone])}
              style={{ left: flow.left, top: flow.top, height: flow.height }}
            >
              <span className="sr-only">{flow.label}</span>
            </li>
          ))}
        </ul>
        <span />

        <div className="n relative h-5 text-[13px] whitespace-nowrap text-muted">
          {chart.ticks.map((tick, index) => (
            <span
              key={tick.left}
              className={cx(
                "absolute",
                tick.today && "font-semibold text-accent",
                index === chart.ticks.length - 1 && "-translate-x-3/5",
                index % 2 === 1 && "max-sm:hidden",
              )}
              style={{ left: tick.left }}
            >
              {tick.text}
            </span>
          ))}
        </div>
        <span />
      </div>

      <div className="flex flex-wrap gap-x-[18px] gap-y-1.5 text-[13px] text-muted">
        <Key fill="bg-income">Money in</Key>
        <Key fill="bg-ink">Money out</Key>
        {chart.hasPurchase ? <Key fill="bg-accent">Your purchase</Key> : null}
        <span>Bar height shows the amount.</span>
      </div>
    </>
  );
}

function Key({ fill, children }: { fill: string; children: string }) {
  return (
    <span className="flex items-center gap-1.5">
      <span aria-hidden="true" className={cx("h-3 w-1.5 rounded-[2px]", fill)} />
      {children}
    </span>
  );
}
