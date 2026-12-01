import type { DashboardAckFile, DashboardMergeAck } from "@codeden/contracts";

/** Control, format and separator characters: shown as ⟨U+…⟩ so a name can't hide or mimic. */
const UNUSUAL = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

/** A file name as the confirm shows it: every unusual character made visible. Exported for tests. */
export function visiblePath(path: string): string {
  return path.replace(
    UNUSUAL,
    (c) => `⟨U+${(c.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}⟩`,
  );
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
        {files.map((file, i) => (
          // By place: two shown paths can be the same text (a hidden name), never the same row.
          // biome-ignore lint/suspicious/noArrayIndexKey: the list is the server's, in its order.
          <li key={i} className="flex flex-wrap items-baseline gap-x-2" data-testid="ack-file">
            <span className="font-mono text-[11px] break-all">{visiblePath(file.path)}</span>
            {file.hidden && (
              <span className="text-[11px] text-muted-foreground italic">
                (name hidden: looks like a secret)
              </span>
            )}
            <span className="text-[11px] text-muted-foreground">{file.why.join(" · ")}</span>
          </li>
        ))}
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
