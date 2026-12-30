import type { HardenComputeLine, HardenComputeReport, UsageQuery } from "@codeden/contracts";
import { useQuery } from "@tanstack/react-query";
import { Fragment, useState } from "react";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { money } from "@/components/usage/format";
import { useClient } from "@/lib/api";
import { cn } from "@/lib/utils";
import { duration } from "./live-stats";
import { sandboxesKey } from "./use-sandboxes";

type View = "bySession" | "byProject" | "bySource";

const VIEWS: { id: View; label: string; head: string }[] = [
  { id: "bySession", label: "Sessions", head: "Session" },
  { id: "byProject", label: "Projects", head: "Project" },
  { id: "bySource", label: "Started by", head: "Started by" },
];

/**
 * The Usage page's compute section (design §10.3): what cloud sandboxes cost in the range, per
 * session, project and who started the work, beside the token figures above it. Every figure is
 * an estimate from the provider's reported usage and the dated price table (marked "≈", "live"
 * while a run is still going) unless the provider reported dollars. Hidden when no sandbox ran
 * in the range; one call site on the reports page.
 */
export function HardenComputeSection({ query }: { query: UsageQuery }) {
  const client = useClient();
  const [view, setView] = useState<View>("bySession");
  const range = { from: query.from, to: query.to, projectId: query.projectId };
  const report = useQuery({
    queryKey: [...sandboxesKey, "compute", range],
    queryFn: () => client.hardenSandboxes.compute(range),
  });
  const data = report.data;
  if (!data || (data.ledger.state === "ok" && data.bySession.length === 0)) return null;
  return (
    <section className="space-y-3" data-testid="harden-compute">
      <div className="flex flex-wrap items-baseline gap-2">
        <h2 className="text-sm font-medium">Compute in sandboxes</h2>
        <span className="text-2xs text-muted-foreground">
          {data.estimated ? "estimated from reported usage and list prices" : "as reported"}
        </span>
        <span
          className="ml-auto font-mono text-sm font-medium tabular-nums"
          data-testid="harden-compute-total"
        >
          {money(data.totalUsd, data.estimated)}
        </span>
      </div>
      {data.ledger.state !== "ok" ? (
        <p
          className="rounded-xl border border-destructive/40 bg-card px-4 py-3 text-xs"
          role="alert"
          data-testid="harden-compute-problem"
        >
          {data.ledger.reason}
        </p>
      ) : (
        <div className="rounded-xl border border-border bg-card px-2">
          <div className="flex gap-1 px-2 pt-2" role="tablist">
            {VIEWS.map((v) => (
              <button
                key={v.id}
                type="button"
                role="tab"
                aria-selected={view === v.id}
                className={cn(
                  "rounded-md px-2 py-1 text-2xs",
                  view === v.id ? "bg-muted font-medium" : "text-muted-foreground",
                )}
                onClick={() => setView(v.id)}
              >
                {v.label}
              </button>
            ))}
          </div>
          <ComputeTable
            lines={data[view]}
            head={VIEWS.find((v) => v.id === view)?.head ?? ""}
            report={data}
          />
        </div>
      )}
    </section>
  );
}

/** "Includes $0.15 data transfer": the parts of a line's cost that aren't run time; null: none. */
export function lineParts(line: HardenComputeLine): string | null {
  const parts = [
    line.transferUsd ? `${money(line.transferUsd, true)} data transfer` : null,
    line.storageUsd ? `${money(line.storageUsd, true)} snapshot storage` : null,
  ].filter(Boolean);
  if (parts.length === 0) return null;
  const transfer = line.transferUsd
    ? ". Data transfer is counted at the region's rate unless the backend's plan, read by its test or stated by you on Settings › Sandboxes, includes it"
    : "";
  return `Includes ${parts.join(" and ")}${transfer}`;
}

function ComputeTable({
  lines,
  head,
  report,
}: {
  lines: HardenComputeLine[];
  head: string;
  report: HardenComputeReport;
}) {
  return (
    <Table className="text-xs" data-testid="harden-compute-table">
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          <TableHead className="h-8 text-2xs">{head}</TableHead>
          <TableHead className="h-8 text-right text-2xs">Runs</TableHead>
          <TableHead className="h-8 text-right text-2xs">Run time</TableHead>
          <TableHead className="h-8 text-right text-2xs">Compute</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {lines.map((line, i) => (
          <Fragment key={line.key}>
            {line.kind === "image" && lines[i - 1]?.kind !== "image" && (
              <TableRow className="hover:bg-transparent" data-testid="harden-compute-images">
                <TableCell colSpan={4} className="pt-3 pb-1 text-2xs text-muted-foreground">
                  Runner images: preparing and storing the image new sandboxes start from (no
                  session's)
                </TableCell>
              </TableRow>
            )}
            <TableRow data-testid="harden-compute-line">
              <TableCell className="max-w-80 truncate py-2 font-medium">{line.label}</TableCell>
              <TableCell className="py-2 text-right text-muted-foreground tabular-nums">
                {line.runs > 0 ? line.runs : "—"}
              </TableCell>
              <TableCell className="py-2 text-right text-muted-foreground tabular-nums">
                {line.runs > 0 ? duration(line.wallMs) : "—"}
              </TableCell>
              <TableCell
                className="py-2 text-right font-mono font-medium tabular-nums"
                title={lineParts(line) ?? undefined}
              >
                {money(line.costUsd, report.estimated)}
                {line.live && (
                  <span className="ml-1 font-sans text-3xs font-normal text-muted-foreground">
                    live
                  </span>
                )}
              </TableCell>
            </TableRow>
          </Fragment>
        ))}
      </TableBody>
    </Table>
  );
}
