import { type Item, withoutBidi } from "@codeden/contracts";
import { type Activity, activityOf } from "@/components/factory-view/scene/activity";
import type { DoingAct } from "../model/engine";

/** What somebody does, in a few plain words, and the little picture that goes with it. */
export interface ActWords {
  act: DoingAct;
  label: string;
}

const words = (act: DoingAct, label: string): ActWords => ({ act, label });
const THINKING = words("think", "Thinking");

/** CodeDen's own tools, by what they are to the person. */
const TOOLS: Record<string, ActWords> = {
  ask_pm: words("ask", "Asking the project manager"),
  message_pm: words("ask", "Handing it to the project manager"),
  message_orchestrator: words("ask", "Reporting back"),
  message_session: words("ask", "Talking to an agent"),
  answer_question: words("ask", "Answering an agent"),
  start_session: words("make", "Starting an agent"),
  stop_session: words("make", "Stopping an agent"),
  create_app_project: words("make", "Creating the project"),
  create_project: words("make", "Creating the project"),
  update_project: words("make", "Changing the project"),
  create_github_repository: words("make", "Creating the repository"),
  commit_project: words("make", "Saving the project"),
  set_autonomy_mode: words("make", "Setting up the factory"),
  read_vision: words("read", "Reading the vision"),
  write_vision: words("write", "Writing the vision"),
  factory_guide: words("read", "Reading how a factory is set up"),
  factory_setup_status: words("read", "Checking the setup"),
  factory_status: words("read", "Checking on the factory"),
  factory_submit_analysis: words("write", "Handing in the plan"),
  factory_report_reproduction: words("write", "Reporting what it found"),
  factory_submit_review: words("write", "Handing in the review"),
  get_overview: words("read", "Looking over your projects"),
  list_projects: words("read", "Looking over your projects"),
  list_inbox: words("read", "Checking what waits for you"),
  list_sessions: words("read", "Checking on the agents"),
  get_session: words("read", "Checking on an agent"),
  get_project_status: words("read", "Checking on the project"),
  list_issues: words("read", "Reading the issues"),
  get_issue: words("read", "Reading the issue"),
  create_issue: words("write", "Writing down the work"),
  triage_issue: words("write", "Sorting the issue"),
  create_pull_request: words("make", "Opening the pull request"),
  get_pr_status: words("read", "Checking the pull request"),
  generate_image: words("make", "Making a picture"),
  read_project_notes: words("read", "Reading the notes"),
  update_project_notes: words("write", "Updating the notes"),
};
const WORKING = words("run", "Working on it");

const nameOf = (path: string) => path.split(/[\\/]/).at(-1) || path;

/** The same for an activity of an agent (`activityOf`), whose words are redacted and short. */
export function activityWords({ kind, text }: Activity): ActWords {
  if (kind === "think") return THINKING;
  const tool = /(?:^codeden · |mcp__codeden__)(\w+)/.exec(text)?.[1];
  if (tool) return TOOLS[tool] ?? WORKING;
  const [, does = "", what = ""] = /^(\w+):? (.+)$/s.exec(withoutBidi(text)) ?? [];
  if (kind === "search") return words("search", "Searching the code");
  if (does === "Edit")
    return words("edit", `Editing ${/^\d+ files$/.test(what) ? what : nameOf(what)}`);
  if (does === "Read") return words("read", `Reading ${nameOf(what)}`);
  if (does === "Run") return words("run", `Running ${what}`);
  if (does === "Web") return words("search", "Looking on the web");
  if (kind === "web") return words("search", "Using the browser");
  return WORKING;
}

/** What the last things in a turn say its agent does now; `items`: the latest first. */
export function nowDoing(items: Iterable<Item>): ActWords {
  let isLast = true;
  for (const item of items) {
    if (item.kind === "user_message") break;
    const isOn = item.status === "in_progress";
    if (isOn && item.kind === "subagent") return words("crew", "A helper is looking into it");
    if (isOn && item.kind === "tool_call") {
      const own = item.toolKind === "mcp" && item.server === "codeden" ? TOOLS[item.tool] : null;
      const activity = activityOf(item);
      return own ?? (activity ? activityWords(activity) : WORKING);
    }
    if (isLast && isOn && item.kind === "assistant_message" && item.text.trim())
      return words("write", "Writing");
    isLast = false;
  }
  return THINKING;
}
