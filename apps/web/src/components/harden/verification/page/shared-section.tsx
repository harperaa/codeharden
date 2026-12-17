import type {
  VerificationGlobalLessonView,
  VerificationLessonEffect,
  VerificationShareCandidate,
} from "@codeden/contracts";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useProject } from "@/lib/queries";
import { useShared } from "./use-learning";
import { words } from "./use-verification";

/**
 * The "All projects" block's Shared lines (`docs/codeharden-verification-page.md`, "Shared across
 * projects"; phase 6): lessons offered for all projects with **Use in all projects** (a person
 * reads and may edit the text, then confirms), the global lessons with where each is in force and
 * what it did there, and each shared check's adoption.
 */

const per10 = (v: number | null) => (v === null ? "–" : v.toFixed(1));

const effectText = (e: VerificationLessonEffect | null) => {
  if (!e) return "";
  if (e.verdict === "reduces" || e.verdict === "no_effect") {
    return `${words(e.verdict)} (${per10(e.before.per10)} → ${per10(e.after.per10)} per 10 runs)`;
  }
  return words(e.verdict);
};

const Muted = ({ children }: { children: React.ReactNode }) => (
  <span className="text-muted-foreground">{children}</span>
);

function ProjectName({ id }: { id: string }) {
  return <>{useProject(id)?.name ?? id}</>;
}

function Candidate({ c }: { c: VerificationShareCandidate }) {
  const { confirm } = useShared();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(c.text ?? "");
  const why =
    c.basis === "reduces"
      ? `reduces ${words(c.cause)} in `
      : `${words(c.cause)} recurs in ${c.projects.length} projects, from `;
  return (
    <li className="space-y-1" data-testid="shared-candidate">
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 break-words">{c.text ?? <Muted>(no lesson yet)</Muted>}</span>
        <Muted>
          {why}
          <ProjectName id={c.sourceProjectId} />
          {c.effect ? ` · ${effectText(c.effect)}` : ""}
        </Muted>
        {!editing && (
          <Button size="xs" variant="outline" onClick={() => setEditing(true)}>
            Use in all projects…
          </Button>
        )}
      </div>
      {editing && (
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            confirm.mutate(
              { candidate: c.key, text: text.trim() },
              { onSuccess: () => setEditing(false) },
            );
          }}
        >
          <Input
            aria-label="The lesson's text for every project"
            className="h-6 min-w-64 flex-1 text-xs"
            value={text}
            maxLength={300}
            onChange={(e) => setText(e.target.value)}
          />
          <Button size="xs" type="submit" disabled={confirm.isPending || text.trim() === ""}>
            Confirm
          </Button>
          <Button size="xs" variant="ghost" type="button" onClick={() => setEditing(false)}>
            Cancel
          </Button>
          <p className="w-full text-muted-foreground text-xs">
            It reaches the briefs of every project that learns from reviews. Read it as it will be
            given: text from one repository reaches the others only through you.
          </p>
        </form>
      )}
    </li>
  );
}

function GlobalLesson({ v }: { v: VerificationGlobalLessonView }) {
  const { action } = useShared();
  const g = v.lesson;
  if (g.state === "withdrawn") return null;
  return (
    <li className="space-y-1" data-testid="shared-lesson">
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 break-words">{g.text}</span>
        <Muted>
          {words(g.cause)} · from <ProjectName id={g.source.projectId} />
        </Muted>
        <Button
          size="xs"
          variant="ghost"
          disabled={action.isPending}
          onClick={() => action.mutate({ id: g.id, action: "withdraw" })}
        >
          Withdraw
        </Button>
      </div>
      <ul className="ml-4 space-y-0.5">
        {v.projects
          .filter((p) => !p.source)
          .map((p) => (
            <li key={p.projectId} className="flex flex-wrap items-center gap-2 text-xs">
              <ProjectName id={p.projectId} />
              <Muted>
                {p.retired ? "retired" : p.inBriefs ? "in briefs" : "not carried now"}
                {p.effect ? ` · ${effectText(p.effect)}` : ""}
              </Muted>
              <Button
                size="xs"
                variant="ghost"
                disabled={action.isPending}
                onClick={() =>
                  action.mutate({
                    id: g.id,
                    action: p.retired ? "restore" : "retire",
                    projectId: p.projectId,
                  })
                }
              >
                {p.retired ? "Restore" : "Retire"}
              </Button>
            </li>
          ))}
      </ul>
    </li>
  );
}

export function SharedSection() {
  const { query } = useShared();
  if (query.isPending) return <Muted>Loading shared lessons…</Muted>;
  if (query.isError) return <Muted>Shared lessons couldn't be loaded: {query.error.message}</Muted>;
  const v = query.data;
  const lessons = v.lessons.filter((l) => l.lesson.state === "active");
  if (v.candidates.length === 0 && lessons.length === 0 && v.checks.length === 0) return null;
  return (
    <div className="space-y-2 text-sm" data-testid="verification-shared">
      <h3 className="font-semibold text-xs uppercase text-muted-foreground">Shared</h3>
      {(v.candidates.length > 0 || lessons.length > 0) && (
        <ul className="space-y-2">
          {v.candidates.map((c) => (
            <Candidate key={c.key} c={c} />
          ))}
          {lessons.map((l) => (
            <GlobalLesson key={l.lesson.id} v={l} />
          ))}
        </ul>
      )}
      {v.checks.length > 0 && (
        <ul className="space-y-1" data-testid="shared-checks">
          {v.checks.map((c) => (
            <li key={c.proposal.id} className="flex flex-wrap items-center gap-2">
              <span className="font-medium">{c.proposal.title}</span>
              <Muted>
                adopted by {c.adopted} project{c.adopted === 1 ? "" : "s"}, improved in {c.improved}
                {c.declined ? `, declined by ${c.declined}` : ""}
              </Muted>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
