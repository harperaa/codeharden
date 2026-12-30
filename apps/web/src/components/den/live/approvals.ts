import { hasUnseen, type ItemOf, type JsonValue } from "@codeden/contracts";
import { approvalActionLabel } from "@/components/thread/cards/approval-actions";

type Approval = ItemOf<"approval_request">;

/** An approval longer than this is read, and decided, in the window (`window/approval.tsx`). */
export const READABLE = 900;

/**
 * Everything an approval would allow, a line for each fact, or null when not all of it can be read
 * here. The facts are what would really run or be touched, exactly as the request has them, each
 * under its name and none left out because another says the same, and come first. What somebody says about it (the agent, the tool, CodeDen's own rules: the request
 * doesn't tell whose words they are) comes last, on one line and in quotes, so it can't pass for a
 * fact.
 */
export function allowedBy(item: Approval): string | null {
  const { command, paths = [], url, toolName, cwd } = item;
  const { input, claim } = givenTo(item);
  if (!saysAll(item, input)) return null;

  const facts = [
    fact("Asks for", approvalActionLabel[item.action]),
    command !== undefined && fact("Command", command),
    paths.length > 0 && fact(paths.length === 1 ? "File" : "Files", paths.join("\n")),
    url !== undefined && fact("Address", url),
    toolName !== undefined && fact("Tool", toolName),
    input.length > 0 &&
      `With:\n${indent(input.map(([key, value]) => fact(key, written(value))).join("\n"))}`,
    cwd !== undefined && fact("In", cwd),
    claim !== null && quoted("Described as", claim),
    item.reason !== undefined && quoted("Reason given", item.reason),
  ].filter((line) => typeof line === "string");
  const text = facts.join("\n");
  const isPlain = !hasUnseen(item.title + text) && !/[\n\t]/.test(item.title);
  return text.length <= READABLE && isPlain ? text : null;
}

/**
 * Whether the request itself says all of what it would allow. One that only names a file doesn't say
 * what happens to it, and one for the network doesn't always say which address.
 */
function saysAll(item: Approval, input: readonly [string, JsonValue][]): boolean {
  if (item.action === "plan") return false;
  if (item.action === "network") return item.url !== undefined || inputOf(item).length > 0;
  const isPath = (value: JsonValue) => typeof value === "string" && item.paths?.includes(value);
  // Two files under their names, such as the source of a move and where it goes, say it too.
  const says = input.some(([, value]) => !isPath(value)) || input.length > 1;
  if (item.command !== undefined || item.url !== undefined || says) return true;
  return !item.paths?.length && item.toolInput !== undefined && item.toolInput !== null;
}

/** What the tool would be given besides its command, and what the agent claims about that. */
export function givenTo(item: Approval): { input: [string, JsonValue][]; claim: string | null } {
  const { command } = item;
  const input: [string, JsonValue][] = [];
  let claim: string | null = null;
  for (const [key, value] of inputOf(item)) {
    // What an agent calls its command is a claim; any other tool gets its description as data.
    if (command !== undefined && key === "description" && typeof value === "string") claim = value;
    // The command itself stands under that very name already.
    else if (key !== "command" || value !== command) input.push([key, value]);
  }
  return { input, claim };
}

/** What the tool would be given, by name. */
function inputOf({ toolInput }: Approval): [string, JsonValue][] {
  if (toolInput === undefined || toolInput === null) return [];
  if (typeof toolInput !== "object" || Array.isArray(toolInput)) return [["input", toolInput]];
  return Object.entries(toolInput);
}

export const written = (value: JsonValue): string => {
  if (typeof value === "string") return value;
  const line = JSON.stringify(value);
  return line.length > 60 ? JSON.stringify(value, null, 2) : line;
};
const indent = (text: string) => text.replace(/^/gm, "  ");
/** Several lines stand under their label and set in, so none of them looks like another fact. */
function fact(label: string, value: string): string {
  const lines = value.replaceAll("\r\n", "\n");
  return lines.includes("\n") ? `${label}:\n${indent(lines)}` : `${label}: ${lines}`;
}
const quoted = (label: string, words: string) => `${label}: “${words.replace(/\s+/g, " ").trim()}”`;
