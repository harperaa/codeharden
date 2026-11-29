import {
  HARDEN_HANDOFF_TEXT,
  type HardenHandoffChange,
  type HardenHandoffChangeKind,
  type HardenHandoffChanges,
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

/** The paths ticked when a listing first shows: every one but those that look like credentials. */
export function defaultTicks(changes: HardenHandoffChanges, before?: ReadonlySet<string>) {
  const listed = new Set(changes.files.map((f) => f.path));
  if (before) return new Set([...before].filter((path) => listed.has(path)));
  return new Set(changes.files.filter((f) => !f.credential).map((f) => f.path));
}

/**
 * Every path the `wip:` commit could take (C10, final review I-E), grouped, scrollable, untracked
 * files marked. A credential-looking file is left out and says so; including it takes a tick of
 * its own. The commit takes exactly the ticked paths.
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
  const leftOut = changes.files.filter((f) => f.credential && !ticked.has(f.path));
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
          Left out (they look like credential files): {leftOut.map((f) => f.path).join(", ")}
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
          {file.from ? `${file.from} → ${file.path}` : file.path}
          {file.kind === "untracked" && (
            <span className="ml-1 font-sans text-muted-foreground">(untracked)</span>
          )}
          {file.credential && (
            <span className="block font-sans text-status-waiting">
              {HARDEN_HANDOFF_TEXT.credentialLeftOut}
            </span>
          )}
        </span>
      </label>
    </li>
  );
}
