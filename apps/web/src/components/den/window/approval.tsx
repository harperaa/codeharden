import { type ItemOf, type JsonValue, unseenMarked } from "@codeden/contracts";
import type { ReactNode } from "react";
import { MultiFileDiff } from "@/components/on-demand";
import { approvalActionLabel } from "@/components/thread/cards/approval-actions";
import { DIFF_SURFACE_CSS } from "@/lib/diff-theme";
import { useResolvedTheme } from "@/stores/theme";
import { givenTo, written } from "../live/approvals";

/** A value longer than this gets a block of its own instead of a line. */
const LINE = 120;
/** How tools name the one file they work on. */
const FILE_KEYS = new Set(["file_path", "filePath", "path", "notebook_path"]);
/** How tools name what they replace, and with what. */
const REPLACES = [
  ["old_string", "new_string"],
  ["old_str", "new_str"],
  ["oldString", "newString"],
] as const;

/** As it is written; what nobody can see is shown by its number. */
const exact = (text: string) => unseenMarked(text.replaceAll("\r\n", "\n"));

/**
 * Everything an approval would allow, however long: each fact under its name, then what would be
 * written or replaced, in full.
 */
export function ApprovalDetails({ item }: { item: ItemOf<"approval_request"> }) {
  const { command, paths = [], url, toolName, cwd, reason } = item;
  const { input, claim } = givenTo(item);
  const file = paths.length === 1 ? paths[0] : undefined;
  const text = new Map(input.filter((e): e is [string, string] => typeof e[1] === "string"));
  const replaced = REPLACES.find(([from, to]) => text.has(from) && text.has(to));
  const rest = input.filter(([key, value]) => {
    if (replaced?.some((name) => name === key)) return false;
    // The file stands under that name already.
    return !(FILE_KEYS.has(key) && value === file);
  });
  const isLong = ([, value]: [string, JsonValue]) => {
    const words = written(value);
    return words.length > LINE || words.includes("\n");
  };
  return (
    <div className="space-y-6">
      {(reason || claim) && (
        <div className="space-y-1.5 text-[15px] leading-relaxed text-foreground/80">
          {reason && <p>{exact(reason)}</p>}
          {claim && <p>The agent describes it as “{exact(claim)}”.</p>}
        </div>
      )}
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-6 gap-y-2 text-sm">
        <Fact name="Asks for">{approvalActionLabel[item.action]}</Fact>
        {paths.length > 0 && (
          <Fact name={file ? "File" : "Files"} isExact>
            {paths.join("\n")}
          </Fact>
        )}
        {url && (
          <Fact name="Address" isExact href={url}>
            {url}
          </Fact>
        )}
        {toolName && <Fact name="Tool">{toolName}</Fact>}
        {rest
          .filter((e) => !isLong(e))
          .map(([key, value]) => (
            <Fact key={key} name={key} isExact>
              {written(value)}
            </Fact>
          ))}
        {cwd && (
          <Fact name="In" isExact>
            {cwd}
          </Fact>
        )}
      </dl>
      {command && <Block name="Command">{command}</Block>}
      {replaced && (
        <Change
          file={file ?? ""}
          from={text.get(replaced[0]) ?? ""}
          to={text.get(replaced[1]) ?? ""}
        />
      )}
      {rest.filter(isLong).map(([key, value]) => (
        <Block key={key} name={key === "content" ? "What it writes" : key}>
          {written(value)}
        </Block>
      ))}
    </div>
  );
}

function Fact({
  name,
  isExact = false,
  href,
  children,
}: {
  name: string;
  /** Word for word, in the letters of code. */
  isExact?: boolean;
  /** The person can open it; only web links get this far (the contract checks). */
  href?: string;
  children: string;
}) {
  return (
    <>
      <dt className="text-muted-foreground">{exact(name)}</dt>
      <dd
        className={
          isExact ? "font-mono text-[13px] leading-5.5 whitespace-pre-wrap wrap-anywhere" : ""
        }
      >
        {href ? (
          <a href={href} target="_blank" rel="noopener noreferrer" className="link">
            {exact(children)}
          </a>
        ) : (
          exact(children)
        )}
      </dd>
    </>
  );
}

function Panel({ name, children }: { name: string; children: ReactNode }) {
  return (
    <section className="overflow-hidden rounded-xl border border-foreground/10 bg-foreground/[0.035]">
      <h3 className="border-b border-foreground/10 px-4 py-2.5 text-[13px] font-medium text-muted-foreground">
        {name}
      </h3>
      {children}
    </section>
  );
}

function Block({ name, children }: { name: string; children: string }) {
  return (
    <Panel name={exact(name)}>
      <pre className="px-4 py-3.5 font-mono text-[13px] leading-6 whitespace-pre-wrap wrap-anywhere">
        {exact(children)}
      </pre>
    </Panel>
  );
}

function Change({ file, from, to }: { file: string; from: string; to: string }) {
  const theme = useResolvedTheme();
  const name = file.split(/[\\/]/).at(-1) || "change";
  return (
    <Panel name="What changes">
      <MultiFileDiff
        oldFile={{ name, contents: exact(from) }}
        newFile={{ name, contents: exact(to) }}
        options={{
          theme: { dark: "pierre-dark", light: "pierre-light" },
          themeType: theme,
          diffStyle: "unified",
          overflow: "wrap",
          disableFileHeader: true,
          // Only this piece of the file is known, so its lines have no true numbers.
          disableLineNumbers: true,
          unsafeCSS: DIFF_SURFACE_CSS,
        }}
      />
    </Panel>
  );
}
