import { formatHardenReleaseDate, type HardenReleaseList } from "@codeden/contracts";
import { Markdown } from "@/components/thread/markdown";

/**
 * Every release a person skipped, newest first, each under its version and date with its notes
 * in full: the offered release on top, the one they run and anything older not listed. The
 * notes are the changelog's text, rendered by the same sanitising Markdown renderer as before.
 */
export function HardenReleaseListView({ list }: { list: HardenReleaseList }) {
  return (
    <div data-testid="whats-new-releases" className="flex flex-col">
      {list.entries.map((entry, index) => {
        const date = formatHardenReleaseDate(entry.date);
        const id = `whats-new-${entry.version}`;
        return (
          <section
            key={entry.version}
            aria-labelledby={id}
            data-testid="whats-new-release"
            data-version={entry.version}
            className={index === 0 ? "pb-4" : "border-t py-4"}
          >
            <h3
              id={id}
              className="sticky top-0 z-10 mb-2 bg-popover py-1 font-semibold text-foreground"
            >
              {entry.version}
              {date && <span className="font-normal text-muted-foreground"> · {date}</span>}
            </h3>
            {entry.body ? (
              <Markdown>{entry.body}</Markdown>
            ) : (
              <p className="text-muted-foreground">No notes for this release.</p>
            )}
          </section>
        );
      })}
      {list.more > 0 && (
        <p data-testid="whats-new-more" className="border-t pt-4 text-muted-foreground">
          {list.more === 1 ? "1 earlier release" : `${list.more} earlier releases`} after{" "}
          {list.since ?? "your version"} {list.more === 1 ? "isn't" : "aren't"} listed here.{" "}
          <a
            href={list.changelogUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="underline underline-offset-2"
          >
            Read them in the full changelog
          </a>
          .
        </p>
      )}
    </div>
  );
}
