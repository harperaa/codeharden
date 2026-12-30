import { HARDEN_AUTOMATIC_REVIEWER, type RoleDefaults, type Settings } from "@codeden/contracts";
import { AgentPicker } from "@/components/factory/agents-tuning";
import { hardenSuggestedJobs } from "@/components/harden/setup-reviewer";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useSettings } from "./settings-ui";
import { type SuggestedAgent, useSuggestedAgent } from "./suggested-agent";

const FIRST_READY = "Automatic: the first ready agent and its default model";

/** Every job an agent has in CodeDen, in the order work passes through them. */
const JOBS = [
  {
    id: "orchestrator",
    label: "Orchestrator",
    help: "The one you talk to about everything.",
    auto: FIRST_READY,
    /** What happens while the chosen agent can't work. */
    meanwhile: "it can't answer",
  },
  {
    id: "pm",
    label: "Project managers",
    help: "Plan the work of each project and follow it up.",
    auto: FIRST_READY,
    meanwhile: "they can't answer",
  },
  {
    id: "agent",
    label: "Coding agents",
    help: "Write the code, in your own sessions and in factories.",
    auto: FIRST_READY,
    meanwhile: "factories build with another one that is ready",
  },
  {
    id: "docs",
    label: "Documentation writers",
    help: "Write guides and other docs in factories.",
    auto: "Automatic: the same agent as for coding",
    meanwhile: "factories write docs with another one that is ready",
  },
  {
    id: "reviewer",
    label: "Reviewers",
    help: "Check what a factory built before it goes in.",
    auto: `Automatic: ${HARDEN_AUTOMATIC_REVIEWER}`,
    meanwhile: "the agent that built it reviews, in a fresh session",
  },
  {
    id: "scout",
    label: "Scouts",
    help: "Find work by themselves in a dark factory.",
    auto: "Automatic: the same agent as for coding",
    meanwhile: "another one that is ready scouts",
  },
] as const;

export type AgentJob = (typeof JOBS)[number]["id"];
export type JobChoices = Record<AgentJob, RoleDefaults>;

const ALL = JOBS.map(({ id }) => id);
const AUTO: RoleDefaults = { provider: "auto", model: null, effort: null, speed: null };

export const choicesOf = ({ providers, factory }: Settings): JobChoices => ({
  orchestrator: providers.orchestrator,
  pm: providers.pm,
  agent: providers.agent,
  docs: factory.docs,
  reviewer: factory.reviewer,
  scout: factory.scout,
});

/** The settings to save for these jobs. */
export function toSettings(choices: Partial<JobChoices>) {
  const { orchestrator, pm, agent, docs, reviewer, scout } = choices;
  const given = (jobs: Partial<JobChoices>) =>
    Object.fromEntries(Object.entries(jobs).filter(([, choice]) => choice));
  return {
    providers: given({ orchestrator, pm, agent }),
    factory: given({ docs, reviewer, scout }),
  };
}

/** One choice for these jobs. A scout runs at its model's own effort. */
export const forAll = (choice: RoleDefaults, jobs: readonly AgentJob[] = ALL) =>
  Object.fromEntries(
    jobs.map((job) => [job, job === "scout" ? { ...choice, effort: null } : choice]),
  ) as Partial<JobChoices>;

export const isAllAutomatic = (choices: JobChoices) =>
  Object.values(choices).every(({ provider }) => provider === "auto");

const isSame = (a: RoleDefaults, b: RoleDefaults, job: AgentJob) =>
  a.provider === b.provider &&
  a.model === b.model &&
  (a.speed ?? null) === (b.speed ?? null) &&
  (job === "scout" || a.effort === b.effort);

/** One row for all these jobs together, then one for each. */
export function AgentRows({
  jobs = ALL,
  choices,
  suggested,
  onChange,
  onOpenSetup,
}: {
  jobs?: readonly AgentJob[];
  choices: JobChoices;
  suggested: SuggestedAgent | null;
  onChange: (next: Partial<JobChoices>) => void;
  /** Where an agent is signed in, when that isn't another page. */
  onOpenSetup?: () => void;
}) {
  const shown = JOBS.filter(({ id }) => jobs.includes(id));
  const first = choices[jobs[0] ?? "agent"];
  const isOne = (choice: RoleDefaults) => jobs.every((job) => isSame(choice, choices[job], job));
  const isAlike = isOne(first);
  // CodeHarden: our suggestion leaves the reviewer as it is (harden/setup-reviewer.ts).
  const offered = hardenSuggestedJobs(jobs);
  return (
    <>
      <AgentPicker
        label="All of these"
        help="The same agent and model for every job below."
        note={
          suggested && !offered.every((job) => isSame(suggested.choice, choices[job], job)) ? (
            <button
              type="button"
              className="rounded-sm text-left underline underline-offset-2 hover:text-foreground"
              onClick={() => onChange(forAll(suggested.choice, offered))}
            >
              Use {suggested.name}, our suggestion for what you have set up
            </button>
          ) : // One agent for everything says once why it can't work.
          isAlike ? undefined : null
        }
        {...first}
        speed={first.speed}
        mixed={isAlike ? undefined : "Different agents"}
        autoDescription="Automatic for every job"
        meanwhile="factories work with another one that is ready"
        onOpenSetup={onOpenSetup}
        onChange={(provider, model, effort, speed) =>
          onChange(forAll(provider === "auto" ? AUTO : { provider, model, effort, speed }, jobs))
        }
      />
      {shown.map(({ id, label, help, auto, meanwhile }) => (
        <AgentPicker
          key={id}
          label={label}
          help={help}
          {...choices[id]}
          effort={id === "scout" ? undefined : choices[id].effort}
          speed={choices[id].speed}
          autoDescription={auto}
          meanwhile={meanwhile}
          note={isAlike ? null : undefined}
          onOpenSetup={onOpenSetup}
          onChange={(provider, model, effort, speed) =>
            onChange({ [id]: provider === "auto" ? AUTO : { provider, model, effort, speed } })
          }
        />
      ))}
    </>
  );
}

/**
 * The agent and model for each job, everywhere in CodeDen: in Settings, and from the tutorial.
 * A project can still choose its own.
 */
export function AgentDefaults({ jobs }: { jobs?: readonly AgentJob[] }) {
  const { settings, update } = useSettings();
  return (
    <AgentRows
      jobs={jobs}
      choices={choicesOf(settings)}
      suggested={useSuggestedAgent()}
      onChange={(next) => update(toSettings(next))}
    />
  );
}

/** The same beside a conversation: the tutorial asks who shall do its work. */
export function AgentDefaultsDialog({
  open,
  onClose,
  jobs,
}: {
  open: boolean;
  onClose: () => void;
  jobs?: readonly AgentJob[];
}) {
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="sm:max-w-xl" data-testid="agent-defaults">
        <DialogHeader>
          <DialogTitle>Who does what</DialogTitle>
          <DialogDescription>
            Pick an agent and a model for each job, or leave it on Automatic. This counts for all
            your projects. You can change it later in Settings, or for one project alone.
          </DialogDescription>
        </DialogHeader>
        <div className="divide-y divide-border rounded-lg border border-border bg-card">
          <AgentDefaults jobs={jobs} />
        </div>
        <div className="flex justify-end">
          <Button onClick={onClose}>Done</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
