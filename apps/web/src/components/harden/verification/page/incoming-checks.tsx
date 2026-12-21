import type { VerificationIncomingSharedCheck } from "@codeden/contracts";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { useLearning } from "./use-learning";
import { words } from "./use-verification";

/**
 * A project's "Proposed checks" from other projects (phase 6): each shared check marked with its
 * source, this project's decision, and Adopt or Decline for a person on this computer. The PM
 * adopts by filing the project's own issue with the adopt line; a person records a decline (or
 * an adoption) here.
 */

const Muted = ({ children }: { children: React.ReactNode }) => (
  <span className="text-muted-foreground">{children}</span>
);

type Decide = ReturnType<typeof useLearning>["decision"];

function decisionText(c: VerificationIncomingSharedCheck): string | null {
  const d = c.decision;
  if (!d) return null;
  if (d.decision === "decline") return `declined: ${d.reason}`;
  const merged = d.pr ? `, merged in #${d.pr}` : "";
  const effect = c.effect ? ` · ${words(c.effect.verdict)}` : "";
  return `adopted as #${d.issue}${merged}${effect}`;
}

function Row({ c, decide }: { c: VerificationIncomingSharedCheck; decide: Decide }) {
  const [mode, setMode] = useState<"adopt" | "decline" | null>(null);
  const [reason, setReason] = useState("");
  const [issue, setIssue] = useState("");
  const [changes, setChanges] = useState("");
  const decided = decisionText(c);
  const issueNumber = Number(issue);
  const valid =
    mode === "decline" ? reason.trim() !== "" : Number.isInteger(issueNumber) && issueNumber > 0;
  return (
    <li className="space-y-1" data-testid="incoming-check">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{c.proposal.title}</span>
        <Muted>
          from {c.sourceName}
          {c.sourceArchived ? " (archived)" : ""}
          {decided ? ` · ${decided}` : ""}
        </Muted>
        {!decided && !mode && (
          <>
            <Button size="xs" variant="outline" onClick={() => setMode("adopt")}>
              Adopt…
            </Button>
            <Button size="xs" variant="ghost" onClick={() => setMode("decline")}>
              Decline…
            </Button>
          </>
        )}
      </div>
      {mode && (
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            decide.mutate(
              {
                id: c.proposal.id,
                body:
                  mode === "decline"
                    ? { decision: "decline", reason: reason.trim() }
                    : {
                        decision: "adopt",
                        reason: "",
                        issue: issueNumber,
                        ...(changes.trim() ? { changes: changes.trim() } : {}),
                      },
              },
              { onSuccess: () => setMode(null) },
            );
          }}
        >
          {mode === "decline" ? (
            <Input
              aria-label="Why this project declines it"
              className="h-6 w-64 text-xs"
              value={reason}
              maxLength={500}
              onChange={(e) => setReason(e.target.value)}
            />
          ) : (
            <>
              <Input
                aria-label="This project's issue number"
                className="h-6 w-24 text-xs"
                inputMode="numeric"
                value={issue}
                onChange={(e) => setIssue(e.target.value)}
              />
              <Input
                aria-label="What it changed from the example (optional)"
                placeholder="What changed (optional)"
                className="h-6 w-64 text-xs"
                value={changes}
                maxLength={500}
                onChange={(e) => setChanges(e.target.value)}
              />
            </>
          )}
          <Button size="xs" type="submit" disabled={decide.isPending || !valid}>
            {mode === "decline" ? "Decline" : "Record adoption"}
          </Button>
          <Button size="xs" variant="ghost" type="button" onClick={() => setMode(null)}>
            Cancel
          </Button>
        </form>
      )}
      <details className="w-full">
        <summary className="cursor-pointer text-muted-foreground text-xs">
          The proposal (data from another project)
        </summary>
        <pre className="mt-1 max-h-64 overflow-auto whitespace-pre-wrap break-words rounded border p-2 text-xs">
          {c.proposal.text}
        </pre>
      </details>
    </li>
  );
}

export function IncomingChecks({
  checks,
  decide,
}: {
  checks: VerificationIncomingSharedCheck[];
  decide: Decide;
}) {
  if (checks.length === 0) return null;
  return (
    <div className="space-y-1" data-testid="verification-incoming-checks">
      <Muted>Proposed checks from other projects:</Muted>
      <ul className="space-y-1">
        {checks.map((c) => (
          <Row key={c.proposal.id} c={c} decide={decide} />
        ))}
      </ul>
    </div>
  );
}
