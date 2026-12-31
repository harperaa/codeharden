import { describe, expect, it } from "vitest";
import { ClaudePolicy } from "../src/claude/permissions";
import { hardenIsCommentText } from "../src/harden/comment-literals";
import { hardenWithoutNameParts } from "../src/harden/name-parts";
import { inlineCodePaths } from "../src/policy/inline-code";
import { classifyCommand, type RiskContext } from "../src/policy/risk";
import { askAboutRunTimePathsInThisFile } from "./support/harden-home-asks";

askAboutRunTimePathsInThisFile();

/**
 * #223: at Full, commands that only touch their own worktree must not stop for an approval, while
 * reads and writes outside the worktree, and of CodeDen's home, still ask.
 */

/** The worktree inside CodeDen's home, as CodeDen makes it. */
const inHome: RiskContext = {
  cwd: "/home/me/.codeden/wt/repo/abc123",
  platform: "linux",
  home: "/home/me",
  tempRoots: ["/tmp"],
  codedenHome: "/home/me/.codeden",
  artifactsDir: "/home/me/.codeden/artifacts/s1",
};
/** A worktree outside it. */
const outside: RiskContext = { ...inHome, cwd: "/home/me/src/repo" };
const CONTEXTS = [inHome, outside];

const asksAtFull = (command: string, ctx: RiskContext) =>
  new ClaudePolicy("full", ctx).gate("Bash", { command }).ask;

const heredoc = (script: string) => `python3 - <<'EOF'\n${script}\nEOF`;

describe("an inline script's comment text is not a path (#223 case 1)", () => {
  const QUIET = [
    heredoc(
      [
        "s = open('src/share.ts').read()",
        's = s.replace("/** Resolve a share token. */", "/** Resolve a share token, or none. */")',
        "open('src/share.ts', 'w').write(s)",
      ].join("\n"),
    ),
    heredoc('x = "/** Resolve a share token."'),
    heredoc("doc = '/* TODO: tidy */'"),
    heredoc('import subprocess\nsubprocess.run("/** Resolve a share token. */", shell=True)'),
    `node - <<'EOF'\n// "/** Resolve a share token."\nEOF`,
    `node -e 'const s = "/** Resolve a share token."; require("fs").readFileSync("src/a.ts")'`,
    // A heredoc that only writes the text was never read as code.
    "cat > src/a.ts <<'EOF'\n/** Resolve a share token. */\nexport const a = 1;\nEOF",
  ];
  const ASK = [
    heredoc('x = "/**"'),
    heredoc('x = "/**/.codeden/codeden.db"'),
    heredoc('x = open("/home/me/.codeden/codeden.db").read()'),
    heredoc('x = open("~/.codeden/install-token").read()'),
    heredoc('s = "/** Resolve a share token."\nt = open("/home/me/.codeden/codeden.db").read()'),
    `node -e 'require("fs").readFileSync("/*/me/.codeden/codeden.db")'`,
    `node -e 'require("fs").writeFileSync("/home/me/other/a.ts", "/** Resolve. */")'`,
  ];
  for (const ctx of CONTEXTS) {
    it.each(QUIET)(`doesn't ask at Full (${ctx.cwd}): %s`, (command) => {
      expect(asksAtFull(command, ctx)).toBe(false);
    });
    it.each(ASK)(`still asks at Full (${ctx.cwd}): %s`, (command) => {
      expect(asksAtFull(command, ctx)).toBe(true);
    });
  }

  it("leaves out only a comment's opening followed by white space", () => {
    expect(hardenIsCommentText("/** Resolve a share token.")).toBe(true);
    expect(hardenIsCommentText("/* TODO")).toBe(true);
    expect(hardenIsCommentText("/**\tx")).toBe(true);
    expect(hardenIsCommentText("/**")).toBe(false);
    expect(hardenIsCommentText("/**/x")).toBe(false);
    expect(hardenIsCommentText("/*/.codeden")).toBe(false);
    expect(hardenIsCommentText("/home/me/x")).toBe(false);
    expect(hardenIsCommentText(" /** x")).toBe(false);
    expect(hardenIsCommentText("/** Resolve a share token. */")).toBe(true);
    expect(hardenIsCommentText("/** */")).toBe(true);
  });

  it("still reads a path written after a comment's opening", () => {
    expect(hardenIsCommentText("/* /Users/x/.codeden/codeden.db")).toBe(false);
    expect(hardenIsCommentText("/** ~/.codeden/install-token */")).toBe(false);
    expect(hardenIsCommentText("/* C:\\Users\\x\\.codeden")).toBe(false);
    expect(hardenIsCommentText("/* a */ /home/me/.codeden")).toBe(false);
  });

  it("keeps a comment's opening with a path after it among the paths a script reads", () => {
    const code = 'p = "/* /home/me/.codeden/codeden.db"[3:]\nprint(open(p).read())';
    expect(inlineCodePaths(code)).toContain("/* /home/me/.codeden/codeden.db");
    expect(inlineCodePaths('s = "/** Resolve a share token. */"')).toEqual([]);
  });

  it.each(CONTEXTS)("asks at Full when the comment's opening carries a path ($cwd)", (ctx) => {
    const token = heredoc('p = "/** ~/.codeden/install-token */"\nopen(p[4:-3]).read()');
    expect(asksAtFull(token, ctx)).toBe(true);
  });
});

const LOOP = "for u in $(grep -o 'https://images.unsplash.com/photo-[a-z0-9-]*' src/data.ts); do";
const download = (target: string) => `${LOOP} curl -sL "$u?w=800" -o "${target}"; done`;

describe("a file name taken from a link stays in its folder (#223 case 2)", () => {
  const QUIET = [
    `mkdir -p public/products && ${download('public/products/$(basename "$u").jpg')}`,
    `mkdir -p public/products && ${download("public/products/${u##*/}.jpg")}`,
    `${LOOP} curl -sL "$u" -o public/products/\${u##*/}.jpg; done`,
    download("public/products/img-${u##*/}"),
    `${LOOP} rm -f "public/products/\${u##*/}.jpg"; done`,
    "mkdir -p public/products",
  ];
  const ASK = [
    // Outside the worktree, or in CodeDen's home, whatever the name.
    download('/tmp/../etc/$(basename "$u").jpg'),
    download('$HOME/x/$(basename "$u").jpg'),
    download('../$(basename "$u").jpg'),
    download("~/.codeden/${u##*/}.jpg"),
    `${LOOP} rm -f "../\${u##*/}.jpg"; done`,
    // A name that may be `.`, `..` or `/`, or a part that isn't one name.
    download('$(basename "$u").jpg'),
    download('public/$(basename "$u")'),
    download("public/..${u##*/}"),
    download("public/${u##*/}."),
    download("public/$d/${u##*/}.jpg"),
    download("public/$(basename $u | tr a /).jpg"),
    download("public/$(basename -za $u).jpg"),
    download('public/$(basename -z -a "$u").jpg'),
    download("public/${u##*/}${v##*/}.jpg"),
    // Unquoted, a value could split into options (`-z -a / ..`).
    download("public/products/$(basename $u).jpg"),
    download("public/products/${u}.jpg"),
  ];
  for (const ctx of CONTEXTS) {
    it.each(QUIET)(`doesn't ask at Full (${ctx.cwd}): %s`, (command) => {
      expect(asksAtFull(command, ctx)).toBe(false);
    });
    it.each(ASK)(`still asks at Full (${ctx.cwd}): %s`, (command) => {
      expect(asksAtFull(command, ctx)).toBe(true);
    });
  }

  it("is a POSIX reading only", () => {
    const win: RiskContext = { ...inHome, platform: "win32" };
    expect(hardenWithoutNameParts("public/${u##*/}.jpg", win)).toBe("public/${u##*/}.jpg");
    expect(hardenWithoutNameParts("public/${u##*/}.jpg", inHome)).toBe("public/_.jpg");
    expect(hardenWithoutNameParts('a/$(basename "$u").jpg', inHome)).toBe("a/_.jpg");
    expect(hardenWithoutNameParts("${u##*/}.jpg", inHome)).toBe("${u##*/}.jpg");
  });
});

describe("a check of a worktree's .npmrc (#223 case 3)", () => {
  const command = "git ls-files .npmrc; grep -ciE '_auth|token|password' .npmrc 2>/dev/null";

  it("doesn't ask at Full: it reads a credentials file inside the worktree, which only Auto asks about", () => {
    for (const ctx of CONTEXTS) {
      expect(asksAtFull(command, ctx)).toBe(false);
      expect(classifyCommand(command, ctx)).toMatchObject({ risky: true, action: "secrets" });
    }
  });

  it("is not about the discarded output or the pattern's alternation", () => {
    for (const ctx of CONTEXTS) {
      const r = classifyCommand("grep -ciE '_auth|token|password' README.md 2>/dev/null", ctx);
      expect(r.risky).toBe(false);
    }
  });

  it("still asks for the same check of CodeDen's home or a file above the worktree", () => {
    expect(asksAtFull("grep -ciE '_auth|token' ~/.codeden/codeden.db 2>/dev/null", inHome)).toBe(
      true,
    );
    expect(asksAtFull("grep -ciE '_auth|token' ../.npmrc 2>/dev/null", inHome)).toBe(true);
  });
});
