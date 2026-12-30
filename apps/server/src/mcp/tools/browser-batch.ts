import { randomUUID } from "node:crypto";
import {
  BrowserElementRef,
  type BrowserTab,
  MAX_FIND_RESULTS,
  MAX_SELECT_VALUES,
} from "@codeden/contracts";
import { z } from "zod";
import { errorMessage } from "../../services/errors";
import { browserAgent } from "../browser-agent";
import { type AnyServerTool, defineTool, type ServerToolContext, ToolError } from "../define";
import {
  browserClick,
  browserNavigate,
  browserPress,
  browserType,
  browserWait,
  tabId,
  waitTimedOut,
} from "./browser";
import { browserFind, browserSnapshot } from "./browser-read";
import { browserSelect } from "./browser-select";
import { browserHover } from "./browser-tabs";

/** Most steps in one batch: a long form, not a whole test plan. */
const MAX_STEPS = 25;
/**
 * Longest a whole batch may take. Agents' own limit for a tool call is 10 minutes
 * (`toolTimeoutSec`), and a call cut off there says nothing about what was done.
 */
const DEADLINE_MINUTES = 4;
export const BATCH_DEADLINE_MS = DEADLINE_MINUTES * 60_000;

/** What a step does, by the tool that does it: a step takes that tool's own arguments. */
const STEPS = {
  navigate: browserNavigate,
  click: browserClick,
  type: browserType,
  press: browserPress,
  hover: browserHover,
  select: browserSelect,
  wait: browserWait,
  snapshot: browserSnapshot,
  find: browserFind,
} as const satisfies Record<string, AnyServerTool>;

type StepName = keyof typeof STEPS;

/**
 * The tools' arguments in one flat shape: far shorter to list than nine schemas. Strict, so a
 * field no step takes is refused instead of quietly doing something else.
 */
const Step = z.strictObject({
  do: z.enum(Object.keys(STEPS) as [StepName, ...StepName[]]),
  ref: BrowserElementRef.optional().describe("click, type, hover, select, snapshot"),
  button: z.enum(["left", "middle", "right"]).optional().describe("click"),
  doubleClick: z.boolean().optional().describe("click"),
  text: z.string().max(100_000).optional().describe("type: the text; wait, find: text to look for"),
  submit: z.boolean().optional().describe("type: press Enter afterwards"),
  key: z.string().min(1).max(60).optional().describe("press"),
  values: z
    .array(z.string().max(1_000))
    .min(1)
    .max(MAX_SELECT_VALUES)
    .optional()
    .describe("select: option labels or values"),
  url: z.string().min(1).max(8_000).optional().describe("navigate"),
  selector: z.string().min(1).optional().describe("wait: until it is visible"),
  networkIdle: z.boolean().optional().describe("wait"),
  timeoutMs: z.int().min(1).max(60_000).optional().describe("wait"),
  role: z.string().max(40).optional().describe("find"),
  maxResults: z.int().min(1).max(MAX_FIND_RESULTS).optional().describe("find"),
  depth: z.int().min(1).max(50).optional().describe("snapshot"),
  tabId: tabId.describe("Only when this step is for another tab than the batch"),
});
type Step = z.infer<typeof Step>;

/** `type e5`: a step in the words of its result. */
const label = (step: Step) => [step.do, step.ref ?? step.key ?? step.url].filter(Boolean).join(" ");

/**
 * A step's arguments for its tool, or what is wrong with them. A field the tool doesn't take is
 * refused rather than dropped: the agent meant something by it.
 */
function argumentsOf(step: Step): { args?: object; problem?: string } {
  const { do: name, ...fields } = step;
  const tool = STEPS[name];
  const given = Object.entries(fields).filter(([, value]) => value !== undefined);
  const extra = given.map(([key]) => key).filter((key) => !(key in tool.input.shape));
  if (extra.length > 0) return { problem: `${name} takes no ${extra.join(" or ")}` };
  const parsed = tool.input.safeParse(Object.fromEntries(given));
  if (parsed.success) return { args: parsed.data };
  const problems = parsed.error.issues.map((i) => [i.path.join("."), i.message].filter(Boolean));
  return { problem: problems.map((p) => p.join(": ")).join("; ") };
}

/** `steps 2 to 5`, or `step 5`. */
const range = (from: number, to: number) =>
  from === to ? `step ${from}` : `steps ${from} to ${to}`;

/**
 * `browser_batch` (§12.2): several browser steps in one call, such as filling a form and
 * submitting it. Each step is the tool of its name, with the same checks, waiting and result.
 * They run in order, and the first that fails ends the batch: later steps were planned for a page
 * that isn't there. For the same reason it ends when the tab a step worked in closes, or another one
 * comes to the front. What its steps read doesn't count as seen by the agent until the whole result
 * is there, so a batch can't type into a site it only just arrived at (`looks.ts` in the runner).
 */
export const browserBatch = defineTool({
  name: "browser_batch",
  description: `Run several browser steps in one call, in order, e.g. fill in a form and submit it: [{"do":"type","ref":"e5","text":"Ada"},{"do":"select","ref":"e7","values":["Netherlands"]},{"do":"click","ref":"e9"},{"do":"snapshot"}]. Each step works like the browser tool of that name and waits for the page to settle. The first step that fails (or a wait that times out) stops the batch, and the result says which one and why. A step without a ref or tabId works in the tab of the step before it. The batch also stops when that tab closes, another is shown, or a step leads to another site you haven't read yet. A batch has ${DEADLINE_MINUTES} minutes in all. Use it when you already know the refs; end with a snapshot or find step to see the outcome.`,
  roles: ["agent"],
  scope: "session",
  input: z.strictObject({
    steps: z.array(Step).min(1).max(MAX_STEPS),
    tabId: tabId.describe(
      "Tab id (t1, t2, ...); default: each ref's own, or the one you last used",
    ),
  }),
  handler: async ({ steps, tabId: given }, ctx) => {
    const { browser } = ctx.services;
    const planned = steps.map((step) => ({ step, ...argumentsOf(step) }));
    const wrong = planned.flatMap(({ step, problem }, i) =>
      problem ? [`- Step ${i + 1} (${label(step)}): ${problem}`] : [],
    );
    if (wrong.length > 0) {
      throw new ToolError(`Nothing was done. Fix these steps:\n${wrong.join("\n")}`);
    }
    const done: string[] = [];
    const end = (i: number, why: string) => {
      const skipped = i + 1 < steps.length ? [`Not run: ${range(i + 2, steps.length)}.`] : [];
      return new ToolError([...done, why, ...skipped].join("\n"));
    };
    const stop = stopSignal(ctx.signal);
    try {
      const by = { ...(await browserAgent(ctx)), batch: randomUUID() };
      const inBatch = { ...ctx, browserAgent: by };
      const front = (tabs: BrowserTab[]) => tabs.find((t) => t.active)?.tabId;
      let shown = front((await browser.agentTabs(ctx.sessionId, by)).tabs);
      for (const [i, { step, args }] of planned.entries()) {
        const named = step.tabId ?? given;
        try {
          const run = () => runStep(step.do, { ...args, tabId: named }, inBatch);
          const result = await unlessStopped(stop.signal, run);
          done.push(`${i + 1}. ${result.replaceAll("\n", "\n   ")}`);
        } catch (error) {
          const reason = errorMessage(error).replace(/\.$/, "");
          throw end(i, `${i + 1}. FAILED (${label(step)}): ${reason}.`);
        }
        if (i + 1 === steps.length) break;
        const { tabs, agentTab } = await browser.agentTabs(ctx.sessionId, by);
        const at = agentTab ?? named;
        const now = front(tabs);
        if (at && !tabs.some((t) => t.tabId === at)) throw end(i, `Stopped: tab ${at} closed.`);
        if (at && now !== at && now !== shown) {
          throw end(i, `Stopped: tab ${now} is shown now instead of ${at}.`);
        }
        shown = now;
      }
      return done.join("\n");
    } finally {
      stop.clear();
    }
  },
});

/** Stops a batch when its call is cancelled or its time is up, with the reason. */
function stopSignal(call: AbortSignal): { signal: AbortSignal; clear: () => void } {
  const controller = new AbortController();
  const cancel = () => controller.abort("the call was cancelled");
  const timer = setTimeout(
    () => controller.abort(`the batch ran out of its ${DEADLINE_MINUTES} minutes`),
    BATCH_DEADLINE_MS,
  );
  if (call.aborted) cancel();
  else call.addEventListener("abort", cancel, { once: true });
  return {
    signal: controller.signal,
    clear: () => {
      clearTimeout(timer);
      call.removeEventListener("abort", cancel);
    },
  };
}

/** The step's result, or the reason the batch stopped, whichever is first. */
function unlessStopped<T>(signal: AbortSignal, step: () => Promise<T>): Promise<T> {
  if (signal.aborted) return Promise.reject(new ToolError(`${signal.reason} before it`));
  return new Promise((resolve, reject) => {
    const stop = () =>
      reject(new ToolError(`${signal.reason} while this step ran; it may still finish`));
    signal.addEventListener("abort", stop, { once: true });
    step()
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", stop));
  });
}

async function runStep(
  name: StepName,
  args: object,
  ctx: ServerToolContext<"session">,
): Promise<string> {
  const tool: AnyServerTool = STEPS[name];
  const result = String(await tool.handler(args, ctx as never));
  // A wait on its own reports a timeout as its answer; here the next steps depend on it.
  if (waitTimedOut(result)) throw new ToolError("timed out before it matched");
  return result;
}
