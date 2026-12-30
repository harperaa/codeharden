import { Link } from "@tanstack/react-router";
import { SectionHeading } from "@/components/common/bits";
import { cn } from "@/lib/utils";
import { useProjectSpend } from "./api";
import { isApiEquivalent, localToday, longDay, money, shiftDay } from "./format";

/** What a project spends: today, 7 days and month to date, a 14-day trend and its budgets. */
export function ProjectSpendCard({ projectId }: { projectId: string }) {
  const { data } = useProjectSpend(projectId);
  if (!data) return null;
  const max = Math.max(...data.dailyUsd, 0.01);
  const first = shiftDay(localToday(), -13);
  const stats = [
    { label: "Today", value: data.todayUsd },
    { label: "7 days", value: data.last7Usd },
    { label: "This month", value: data.monthUsd },
  ];
  return (
    <section data-testid="project-spend">
      <SectionHeading
        action={
          <Link
            to="/reports"
            search={{ project: projectId }}
            className="text-muted-foreground hover:text-foreground"
          >
            Report
          </Link>
        }
      >
        Spend
      </SectionHeading>
      <dl className="flex justify-between gap-4">
        {stats.map((s) => (
          <div key={s.label}>
            <dt className="text-xs text-muted-foreground">{s.label}</dt>
            <dd className="text-[15px] font-semibold tabular-nums">
              {money(s.value, data.estimated)}
            </dd>
          </div>
        ))}
      </dl>
      <div
        className="mt-3 flex h-10 items-end gap-[3px]"
        role="img"
        aria-label="Daily spend over the last 14 days"
      >
        {data.dailyUsd.map((v, i) => {
          const day = shiftDay(first, i);
          return (
            <div
              key={day}
              title={`${longDay(day)}: ${money(v)}`}
              className="flex-1 rounded-[2px] bg-muted-foreground/45 transition-colors last:bg-primary hover:bg-foreground"
              style={{ height: `${v === 0 ? 4 : Math.max(10, (v / max) * 100)}%` }}
            />
          );
        })}
      </div>
      {isApiEquivalent(data.billing) && (
        <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
          What this work would cost at API prices, not what you're billed.
        </p>
      )}
      {data.budgets.length > 0 && (
        <div className="mt-3 space-y-1 border-t border-border pt-2 text-xs text-muted-foreground">
          {data.budgets.map((b) => (
            <div key={b.budget.id} className="flex items-center gap-2 tabular-nums">
              <span>{b.budget.period === "daily" ? "Daily" : "Monthly"} budget</span>
              <span className="h-1 flex-1 overflow-hidden rounded-full bg-muted">
                <span
                  className={cn(
                    "block h-full rounded-full",
                    b.state === "exceeded"
                      ? "bg-status-failed"
                      : b.state === "warning"
                        ? "bg-status-waiting"
                        : "bg-status-done",
                  )}
                  style={{ width: `${Math.min(100, b.percent)}%` }}
                />
              </span>
              <span>
                {money(b.spentUsd)} / {money(b.budget.limitUsd)}
              </span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
