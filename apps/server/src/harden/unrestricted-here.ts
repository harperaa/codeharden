/**
 * The Unrestricted permission level is chosen on the computer running CodeHarden. A paired device
 * (phone, tablet, another computer through network access) can use a session that has it, lower a
 * level, and save a form that leaves it as it is, but it can't newly set it: not as the default in
 * Settings, for a project, or for a session, also when the session starts from a conflict's card.
 * `hardenThisComputer` (`./this-computer`) asks `setsUnrestricted` for every remote request.
 *
 * A fork or a handoff names no level: it takes its source's, which was chosen here. Automations
 * can't have the level at all (`AutomationLevel`).
 */

export const UNRESTRICTED_HERE_MESSAGE =
  "Unrestricted can only be chosen on the computer running CodeHarden.";

/** The levels in use now, which a request is compared with; undefined for an unknown id. */
export interface CurrentLevels {
  /** Settings' default. */
  settings: () => unknown;
  /** The project's own level; null when it follows Settings. */
  project: (id: string) => unknown;
  session: (id: string) => unknown;
  /** The level of the start request saved with a conflict. */
  conflict: (id: string) => unknown;
}

const LEVEL = "unrestricted";

const field = (value: unknown, key: string): unknown =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)[key]
    : undefined;

/** The id in `/<kind>/<id>` or `/<kind>/<id>/<action>`, decoded as the route decodes it. */
function idIn(path: string, kind: string, action = ""): string | undefined {
  const [, first, id, ...rest] = path.split("/");
  if (first !== kind || !id || rest.join("/") !== action) return undefined;
  try {
    return decodeURIComponent(id);
  } catch {
    return id;
  }
}

/** A lookup that throws for an unknown id: the level is then not known to be set already. */
function known(read: () => unknown): unknown {
  try {
    return read();
  } catch {
    return undefined;
  }
}

/** Whether a start request asks for the level where leaving it out wouldn't give it. */
function starts(request: unknown, now: CurrentLevels): boolean {
  if (field(request, "autonomy") !== LEVEL) return false;
  const projectId = field(request, "projectId");
  const own = typeof projectId === "string" ? known(() => now.project(projectId)) : null;
  return (own ?? now.settings()) !== LEVEL;
}

/** Whether `method path` with this JSON `body` newly sets the Unrestricted level somewhere. */
export function setsUnrestricted(
  method: string,
  path: string,
  body: unknown,
  now: CurrentLevels,
): boolean {
  const wanted = field(body, "autonomy");
  if (method === "PATCH" && path === "/settings") {
    return field(wanted, "default") === LEVEL && now.settings() !== LEVEL;
  }
  if (method === "POST" && path === "/sessions") return starts(body, now);
  if (method === "POST" && path === "/projects") return wanted === LEVEL;
  if (method === "PATCH") {
    const session = idIn(path, "sessions");
    if (session) return wanted === LEVEL && known(() => now.session(session)) !== LEVEL;
    const project = idIn(path, "projects");
    if (!project || wanted === undefined) return false;
    const own = known(() => now.project(project));
    if (own === LEVEL) return false;
    // Following Settings again takes the level when that is Settings' default.
    return wanted === LEVEL || (wanted === null && own !== null && now.settings() === LEVEL);
  }
  const conflict = method === "POST" ? idIn(path, "conflicts", "resolve") : undefined;
  if (!conflict) return false;
  return starts(field(body, "start"), now) && known(() => now.conflict(conflict)) !== LEVEL;
}

/** The requests `setsUnrestricted` reads a body for. */
export const mayCarryLevel = (method: string, path: string): boolean =>
  (method === "PATCH" || method === "POST") &&
  /^\/(?:(?:settings|sessions|projects)(?:\/[^/]+)?|conflicts\/[^/]+\/resolve)$/.test(path);
