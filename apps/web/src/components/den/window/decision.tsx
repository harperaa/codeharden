import { type ItemOf, type RuntimeResponse, SPEC_FEEDBACK_MAX } from "@codeden/contracts";
import { ExternalLink } from "lucide-react";
import type { ReactNode } from "react";
import { mergeBlocker, PrDetailsView, usePrDetails } from "@/components/github/pr-details";
import { useLocalWorkHere } from "@/components/harden/another-device";
import { QuestionCard } from "@/components/thread/cards/question-card";
import { Markdown } from "@/components/thread/markdown";
import { Button } from "@/components/ui/button";
import { platform } from "@/lib/platform";
import { answerKey } from "@/stores/unsaved";
import { DECISIONS, decisionsOf, type OpenSpec, type SettlingCall } from "../live/needs";
import { plainText } from "../live/plain";
import { words } from "../model/words";
import { ApprovalDetails } from "./approval";
import { type Choice, Decide, type Settle } from "./decide";
import type { OpenDecision } from "./use-window";

/** What a decision shows, between the window's own heading and edge. */
export interface DecisionParts {
  /** What kind of thing it is, in a word or two. */
  kind: string;
  title: string;
  body: ReactNode;
  /** The answers, always in view; null when they are in the body. */
  foot: ReactNode;
  isWide?: boolean;
}

export interface Settling {
  settle: Settle;
  isBusy: boolean;
}

/**
 * What waits on the person and has no room in the conversation: all of it, with the same answers
 * and the same calls as the cards of the full app.
 */
export function decisionParts(
  { page, need, engine }: OpenDecision,
  { settle, isBusy }: Settling,
): DecisionParts {
  const deciding = { isBusy, onSettle: settle };
  if (page.kind === "spec") {
    const { projectId, itemId, spec } = page;
    const target = { projectId, itemId, version: spec.version };
    return {
      kind: "The plan",
      title: need.asker ?? need.question,
      body: <Spec spec={spec} />,
      foot: (
        <Decide
          {...deciding}
          choices={[{ label: "Build it", look: "main", call: { do: "approve_spec", ...target } }]}
          inWords={{
            label: "Ask for changes",
            placeholder: "What should change?",
            draft: `spec:${itemId}:${spec.version}`,
            max: SPEC_FEEDBACK_MAX,
            call: (feedback) => (feedback ? { do: "change_spec", ...target, feedback } : null),
          }}
        />
      ),
    };
  }
  if (page.kind === "pull_request")
    return {
      kind: page.canMerge ? "Ready to merge" : "Pull request",
      title: need.asker ?? need.question,
      body: <PrDetailsView prId={page.prId} isFramed={page.canMerge} />,
      foot: <MergeFoot page={page} {...deciding} />,
      isWide: true,
    };

  const { item, sessionId, plan } = page;
  const respond = (response: RuntimeResponse): SettlingCall => ({
    do: "respond",
    sessionId,
    requestId: item.requestId,
    response,
  });
  if (item.kind === "user_question") {
    const { questions } = item;
    return {
      kind: questions.length > 1 ? `${words(questions.length, true)} questions` : "Question",
      title: need.asker ?? `A question from ${engine.state.partner}`,
      body: (
        <QuestionCard
          item={item}
          sessionId={sessionId}
          isPlain
          respond={async (response) => {
            const isSent = await settle(respond(response), saidBy(response));
            if (!isSent) throw new Error("Try it once more.");
          }}
        />
      ),
      foot: null,
    };
  }
  if (item.action === "plan")
    return {
      kind: "Plan",
      title: need.asker ?? `A plan from ${engine.state.partner}`,
      body: <Markdown className="text-[15px]">{plan ?? ""}</Markdown>,
      foot: (
        <Decide
          {...deciding}
          choices={[
            {
              label: "Go ahead",
              look: "main",
              call: respond({ kind: "approval", decision: "allow_once" }),
            },
          ]}
          inWords={{
            label: "Keep planning",
            placeholder: "What should change in the plan? (optional)",
            draft: answerKey(sessionId, item.requestId),
            call: (message) =>
              respond({ kind: "approval", decision: "deny", ...(message ? { message } : {}) }),
          }}
        />
      ),
    };
  return {
    kind: `Needs your approval: ${need.asker ?? engine.state.partner}`,
    title: headingOf(item),
    body: <ApprovalDetails item={item} />,
    foot: (
      <Decide
        {...deciding}
        choices={decisionsOf(item).map(
          (decision): Choice => ({
            label: DECISIONS[decision],
            call: respond({ kind: "approval", decision }),
            ...(decision === "allow_once"
              ? { look: "main" }
              : decision === "allow_session"
                ? { look: "quiet" }
                : {}),
          }),
        )}
      />
    ),
  };
}

/** The title with only the name of its file: the whole path stands right below it. */
function headingOf({ title, paths }: ItemOf<"approval_request">): string {
  const [path] = paths ?? [];
  const name = path?.split(/[\\/]/).at(-1);
  return path && name && paths?.length === 1 ? title.replace(path, () => name) : title;
}

/** What a form's answers come to in the conversation. */
function saidBy(response: RuntimeResponse): string {
  const answers = response.kind === "answer" ? Object.values(response.answers).flat() : [];
  return answers.join(", ") || "Dismiss";
}

function Spec({ spec: { summary, details, criteria } }: { spec: OpenSpec }) {
  return (
    <div className="space-y-6 text-[15px]">
      <Markdown className="text-[15px]">{details ?? summary}</Markdown>
      {criteria.length > 0 && (
        <section>
          <h3 className="font-medium">Done when</h3>
          <ul className="mt-2 list-disc space-y-1.5 pl-5 leading-relaxed">
            {criteria.map((c) => (
              <li key={c}>{plainText(c)}</li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function MergeFoot({
  page: { prId, canMerge },
  isBusy,
  onSettle,
}: {
  page: Extract<OpenDecision["page"], { kind: "pull_request" }>;
  isBusy: boolean;
  onSettle: Settle;
}) {
  const { data: pr } = usePrDetails(prId);
  const elsewhere = useLocalWorkHere(pr);
  // Looked at from another question, it has its own buttons.
  if (!pr || (pr.local && !canMerge)) return null;
  if (elsewhere) return <p className="text-sm text-muted-foreground">{elsewhere}</p>;
  const choices: Choice[] = [
    {
      label: "Merge it",
      look: "main",
      call: { do: "merge", prId, sha: pr.headSha ?? undefined },
      held: mergeBlocker(pr),
    },
    // One on GitHub is turned down there.
    ...(pr.local
      ? [{ label: "Turn it down", call: { do: "close_pull_request", prId } } as const]
      : []),
  ];
  return (
    <Decide
      isBusy={isBusy}
      onSettle={onSettle}
      choices={canMerge && pr.state === "open" ? choices : []}
    >
      {!pr.local && (
        <Button
          size="lg"
          variant="ghost"
          className="ml-auto h-11 px-4.5"
          onClick={() => platform.openExternal(pr.url)}
        >
          On GitHub <ExternalLink />
        </Button>
      )}
    </Decide>
  );
}
