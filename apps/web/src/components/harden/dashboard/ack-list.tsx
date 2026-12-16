import {
  type DashboardAckFile,
  type DashboardMergeAck,
  visibleUnusualPath,
} from "@codeden/contracts";

/**
 * A file name as the confirm shows it: every unusual character (the server's own set, which it
 * treats as protected) made visible as ⟨U+…⟩, so a name can't hide or mimic. Exported for tests.
 */
export function visiblePath(path: string): string {
  return visibleUnusualPath(path);
}

/** The longest path shown whole; a longer one keeps its start and end, the middle elided. */
const PATH_SHOWN_MAX = 48;

/** A long path with its middle elided, so the file's tags stay on its row. Exported for tests. */
export function shortenedPath(shown: string, max: number = PATH_SHOWN_MAX): string {
  const chars = [...shown];
  if (chars.length <= max) return shown;
  const head = Math.ceil((max - 1) * 0.4);
  const tail = max - 1 - head;
  return `${chars.slice(0, head).join("")}…${chars.slice(chars.length - tail).join("")}`;
}

/** Every file a "Protected and sensitive files" tick vouches for: each once, with why. */
function FileList({ files }: { files: DashboardAckFile[] }) {
  return (
    <div className="text-xs">
      <p className="font-medium text-foreground/90">
        Protected and sensitive files ({files.length})
      </p>
      <ul
        // About twelve rows; the rest on scroll, never cut (a longer list isn't offered Merge).
        className="max-h-60 overflow-y-auto rounded bg-muted px-2 py-1 leading-5"
        aria-label={`Protected and sensitive files: ${files.length}`}
        // A scrolled list is reachable by keyboard.
        // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable region needs focus to scroll by keyboard.
        tabIndex={0}
        data-testid="ack-list"
      >
        {files.map((file, i) => {
          const full = visiblePath(file.path);
          // A name with unusual characters is shown whole, so no ⟨U+…⟩ is ever elided.
          const shown = full === file.path ? shortenedPath(full) : full;
          return (
            // By place: two shown paths can be the same text (a hidden name), never the same row.
            // biome-ignore lint/suspicious/noArrayIndexKey: the list is the server's, in its order.
            <li key={i} className="flex items-baseline gap-x-2" data-testid="ack-file">
              {shown === full ? (
                <span className="min-w-0 font-mono text-[11px] break-all">{full}</span>
              ) : (
                // A long path keeps its start and end on the row, with its tags; the whole path on
                // hover, and in place while it has the keyboard's focus.
                <span
                  className="group min-w-0 rounded font-mono text-[11px] focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
                  title={full}
                  // biome-ignore lint/a11y/noNoninteractiveTabindex: focus shows the whole path.
                  tabIndex={0}
                  data-testid="ack-file-path"
                >
                  <span className="break-all group-focus:hidden" aria-hidden="true">
                    {shown}
                  </span>
                  <span className="sr-only group-focus:not-sr-only group-focus:break-all">
                    {full}
                  </span>
                </span>
              )}
              {file.hidden && (
                <span className="shrink-0 text-[11px] text-muted-foreground italic">
                  (name hidden: looks like a secret)
                </span>
              )}
              <span className="ml-auto max-w-[45%] text-right text-[11px] text-muted-foreground">
                {file.why.join(" · ")}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/**
 * One checkbox per reason the scores cap a merge for (protected and sensitive files as one, an
 * untrusted author, a very large change, no tests), each with its specifics. Merge stays disabled
 * until all are ticked, and the server refuses unless the ticked set is exactly the one it
 * computes now.
 */
export function Acknowledgements({
  acks,
  ticked,
  onTick,
}: {
  acks: DashboardMergeAck[];
  ticked: ReadonlySet<string>;
  onTick: (id: string, on: boolean) => void;
}) {
  return (
    <fieldset className="space-y-2 rounded border border-amber-500/50 p-2" data-testid="merge-acks">
      <legend className="px-1 text-xs font-medium">Look before you merge</legend>
      {acks.map((ack) => (
        <div key={ack.id} className="space-y-1">
          <p className="text-xs text-muted-foreground">{ack.reason}</p>
          {ack.files?.length ? <FileList files={ack.files} /> : null}
          <label className="flex items-start gap-2 text-sm text-foreground">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={ticked.has(ack.id)}
              onChange={(e) => onTick(ack.id, e.target.checked)}
            />
            <span>{ack.confirm}</span>
          </label>
        </div>
      ))}
    </fieldset>
  );
}
