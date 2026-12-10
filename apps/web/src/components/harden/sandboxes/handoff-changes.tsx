import {
  HARDEN_HANDOFF_TEXT,
  type HardenHandoffChange,
  type HardenHandoffChangeKind,
  type HardenHandoffChanges,
  hardenEscapePath,
} from "@codeden/contracts";

/** The groups the list shows, in this order. */
const GROUPS: [HardenHandoffChangeKind, string][] = [
  ["modified", "Modified"],
  ["added", "Added"],
  ["deleted", "Deleted"],
  ["renamed", "Renamed"],
  ["untracked", "Untracked (new, never committed)"],
  ["conflicted", "Conflicted"],
];

/** A path left out until it is ticked on its own: a credential-looking or odd name. */
export function needsOwnTick(file: Pick<HardenHandoffChange, "credential" | "oddName">): boolean {
  return file.credential || file.oddName;
}

/**
 * The paths ticked when a listing first shows: every one but those that look like credentials
 * or have invisible, control or look-alike characters in their names.
 */
export function defaultTicks(changes: HardenHandoffChanges, before?: ReadonlySet<string>) {
  const listed = new Set(changes.files.map((f) => f.path));
  if (before) return new Set([...before].filter((path) => listed.has(path)));
  return new Set(changes.files.filter((f) => !needsOwnTick(f)).map((f) => f.path));
}

/** What is at a path, when it isn't a plain file. */
const FORM_NOTE = {
  symlink: HARDEN_HANDOFF_TEXT.symlink,
  submodule: HARDEN_HANDOFF_TEXT.submodule,
  repository: HARDEN_HANDOFF_TEXT.repository,
} as const;

/**
 * Every path the `wip:` commit could take (C10, final review I-E), grouped, scrollable, untracked
 * files marked. A credential-looking file, and a name with invisible, control or look-alike characters (shown
 * escaped), is left out and says so; including it takes a tick of its own. Links, submodules and
 * nested repositories say what the commit takes of them. The commit takes the ticked paths and
 * nothing else, each file with its bytes as they are on disk; a repository filter or conversion
 * on a ticked file refuses it (the runner's `wip_filtered` and `wip_converted`).
 */
export function HandoffChangesList({
  changes,
  ticked,
  onToggle,
  disabled,
}: {
  changes: HardenHandoffChanges;
  ticked: ReadonlySet<string>;
  onToggle: (path: string, on: boolean) => void;
  disabled: boolean;
}) {
  const leftOut = changes.files.filter((f) => needsOwnTick(f) && !ticked.has(f.path));
  return (
    <div className="space-y-2 text-xs" data-testid="handoff-changes">
      <p>
        {changes.files.length} uncommitted change(s). Tick what goes into a <code>wip:</code>{" "}
        commit. {HARDEN_HANDOFF_TEXT.leftOutStay}
      </p>
      <div className="max-h-56 overflow-y-auto rounded-md border p-2" data-testid="handoff-paths">
        {GROUPS.map(([kind, label]) => {
          const files = changes.files.filter((f) => f.kind === kind);
          if (files.length === 0) return null;
          return (
            <section key={kind} className="mb-2 last:mb-0" data-testid={`handoff-group-${kind}`}>
              <h4 className="mb-1 font-medium text-muted-foreground">
                {label} · {files.length}
              </h4>
              <ul className="space-y-1">
                {files.map((file) => (
                  <PathRow
                    key={file.path}
                    file={file}
                    on={ticked.has(file.path)}
                    disabled={disabled}
                    onToggle={onToggle}
                  />
                ))}
              </ul>
            </section>
          );
        })}
      </div>
      {leftOut.length > 0 && (
        <p className="text-status-waiting" data-testid="handoff-left-out">
          Left out (they look like credential files or have odd names):{" "}
          {leftOut.map((f) => hardenEscapePath(f.path)).join(", ")}
        </p>
      )}
    </div>
  );
}

function PathRow({
  file,
  on,
  disabled,
  onToggle,
}: {
  file: HardenHandoffChange;
  on: boolean;
  disabled: boolean;
  onToggle: (path: string, on: boolean) => void;
}) {
  const path = hardenEscapePath(file.path);
  const form = file.form && file.form !== "file" ? FORM_NOTE[file.form] : null;
  return (
    <li>
      <label className="flex items-start gap-2">
        <input
          type="checkbox"
          className="mt-0.5"
          checked={on}
          disabled={disabled}
          onChange={(e) => onToggle(file.path, e.target.checked)}
          data-testid={`handoff-path-${file.path}`}
        />
        <span className="min-w-0 break-all font-mono">
          {file.from ? `${hardenEscapePath(file.from)} → ${path}` : path}
          {file.kind === "untracked" && (
            <span className="ml-1 font-sans text-muted-foreground">(untracked)</span>
          )}
          {form && (
            <span
              className="block font-sans text-muted-foreground"
              data-testid={`handoff-form-${file.path}`}
            >
              {form}
            </span>
          )}
          {file.credential && (
            <span className="block font-sans text-status-waiting">
              {HARDEN_HANDOFF_TEXT.credentialLeftOut}
            </span>
          )}
          {file.oddName && (
            <span className="block font-sans text-status-waiting">
              {HARDEN_HANDOFF_TEXT.oddNameLeftOut}
            </span>
          )}
        </span>
      </label>
    </li>
  );
}
