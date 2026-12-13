import type { DashboardItem, DashboardLink, DashboardScore } from "@codeden/contracts";
import { useNavigate } from "@tanstack/react-router";
import { ExternalLink, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { platform } from "@/lib/platform";
import { cn } from "@/lib/utils";
import { ageLabel } from "./logic";

/** One score's breakdown: every factor with its points, the model's move, the caps. */
function Breakdown({
  title,
  score,
  kind,
}: {
  title: string;
  score: DashboardScore;
  kind: "confidence" | "risk";
}) {
  return (
    <section
      aria-label={`${title} breakdown`}
      className="min-w-0 rounded-md border border-border/70 p-2.5"
    >
      <h4 className="mb-1.5 flex items-baseline justify-between text-xs font-semibold">
        {title}
        <span className="tabular-nums">{score.value} / 100</span>
      </h4>
      <table className="w-full text-xs">
        <tbody>
          {score.factors.map((f) => (
            <tr key={f.id}>
              <td className="py-0.5 pr-2 text-muted-foreground">{f.label}</td>
              <td
                className={cn(
                  "py-0.5 text-right tabular-nums",
                  f.points < 0 && "text-status-failed",
                )}
              >
                {f.id === "start" ? f.points : f.points > 0 ? `+${f.points}` : f.points}
              </td>
            </tr>
          ))}
          <tr className="border-t border-border/60">
            <td className="py-0.5 pr-2 font-medium">Base, from the facts (kept within 0–100)</td>
            <td className="py-0.5 text-right font-medium tabular-nums">{score.base}</td>
          </tr>
          <tr>
            <td className="py-0.5 pr-2 text-muted-foreground">Model (±15 at most)</td>
            <td className="py-0.5 text-right tabular-nums">
              {score.modelDelta > 0 ? `+${score.modelDelta}` : score.modelDelta}
            </td>
          </tr>
        </tbody>
      </table>
      {score.caps.length > 0 && (
        <ul className="mt-1.5 space-y-0.5 text-xs">
          {score.caps.map((c) => (
            <li key={c.id} className={cn(c.applied ? "font-medium" : "text-muted-foreground")}>
              {kind === "confidence" ? `At most ${c.limit}` : `At least ${c.limit}`}: {c.label}
              {c.applied ? " (applied)" : " (holds)"}
            </li>
          ))}
        </ul>
      )}
      {score.modelNote && (
        <p className="mt-1.5 text-xs text-muted-foreground italic">{score.modelNote}</p>
      )}
    </section>
  );
}

function LinkButton({ link }: { link: DashboardLink }) {
  const navigate = useNavigate();
  return (
    <Button
      size="xs"
      variant="outline"
      onClick={() => {
        if (link.url) platform.openExternal(link.url);
        else if (link.to) void navigate({ href: link.to });
      }}
    >
      {link.label}
      {link.url && <ExternalLink />}
    </Button>
  );
}

/** Under an unfolded row: the brief, the five bullets, both breakdowns, what they were made for, links. */
export function ItemDetails({
  item,
  now,
  onRefresh,
}: {
  item: DashboardItem;
  now: number;
  onRefresh: (itemId: string) => void;
}) {
  const a = item.assessment;
  const bullets: Array<[string, string]> = [
    ["Objective", a.summary.objective],
    ["Impact", a.summary.impact],
    ["Risk", a.summary.risk],
    ["Confidence", a.summary.confidence],
    ["Concerns", a.summary.concerns],
  ];
  return (
    <div
      className="space-y-3 border-t border-border/60 bg-muted/20 px-3 py-3 sm:pl-10"
      data-testid="item-details"
    >
      <div className="space-y-2">
        <p className="text-sm leading-relaxed">{a.summary.text}</p>
        <ul className="grid gap-x-6 gap-y-1 text-xs sm:grid-cols-2">
          {bullets.map(([label, text]) => (
            <li key={label}>
              <span className="font-semibold">{label}: </span>
              <span className="text-muted-foreground">{text}</span>
            </li>
          ))}
        </ul>
        <p className="text-2xs text-muted-foreground">
          {a.summary.source === "model"
            ? "Written by the utility model from the facts below; its text is a reading, not a fact."
            : "Written from the facts, not by a model."}
          {item.pending && " A model brief is on its way."}
        </p>
      </div>
      {a.confidence && a.risk && (
        <div className="grid gap-2 md:grid-cols-2">
          <Breakdown title="Merge confidence" score={a.confidence} kind="confidence" />
          <Breakdown title="Risk" score={a.risk} kind="risk" />
        </div>
      )}
      <div className="flex flex-wrap items-center gap-1.5">
        {item.links.map((l) => (
          <LinkButton key={`${l.kind}:${l.label}`} link={l} />
        ))}
        <span className="ml-auto text-2xs text-muted-foreground">
          {a.head ? `For head ${a.head.slice(0, 12)}, ` : ""}made {ageLabel(a.computedAt, now)} ago
        </span>
        <Button
          size="xs"
          variant="ghost"
          onClick={() => onRefresh(item.id)}
          aria-label="Write the brief again"
        >
          <RefreshCw /> Refresh
        </Button>
      </div>
    </div>
  );
}
