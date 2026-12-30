import { describe, expect, it } from "vitest";
import { lookWith } from "../src/harden/disk-looks";
import { scriptTextUse, scriptWork } from "../src/harden/script-text";
import { inSystemTemp } from "../src/harden/system-temp";
import { check, posix, py, windows } from "./support/levels";

/**
 * What Full asks about outside the worktree, what it doesn't, and what is refused
 * (docs/harden/UPSTREAM-DEVIATIONS.md rows 17, 19, 21, 22 and 23): deletes of a path only known when
 * the command runs, `sed -i ''`, the system temp folders, inline scripts and sign-ins.
 */

const ASKS = "ask/ask/allow";
const AUTO = "ask/allow/allow";
const RUNS = "allow/allow/allow";
const REFUSED = "deny/deny/deny";

describe("a delete of a path only known when the command runs", () => {
  it("asks at Full when the command names a path outside the session's folders", () => {
    check(
      [
        `rm -rf "\${X:-/opt/foo}"`,
        `rm -rf "\${X:-"/opt/foo"}"`,
        `D='/opt/foo'; rm -rf "$D/$N"`,
        `bash -c "D='/opt/foo'; rm -rf \\"\\$D/\\$N\\""`,
        `X=\${X:-/opt/foo}; rm -rf "$X"`,
        "rm -rf $(find /opt -name x)",
        `find /opt -type f | while read f; do rm "$f"; done`,
        `sh -c 'rm -rf "$1"' _ /opt/foo`,
        `D=(/opt/a /opt/b); rm -rf "\${D[@]}"`,
        `D=/op""t/x; rm -rf "\${D%/}/$N"`,
        `for f in $(ls /usr/local/bin); do rm "$f"; done`,
      ],
      ASKS,
    );
    check(
      [
        "foreach ($d in Get-ChildItem C:\\tools) { Remove-Item -Recurse $d.FullName }",
        "foreach ($d in Get-ChildItem ..\\other) { Remove-Item -Recurse $d.FullName }",
      ],
      ASKS,
      windows,
    );
  });

  it("asks at Auto alone when it names none", () => {
    check(
      [
        'rm -rf "$OUT"',
        `find . -type f | while read f; do rm "$f"; done`,
        `/usr/bin/find . -name x | while read f; do rm "$f"; done`,
        '#!/bin/bash\nrm -rf "$OUT" 2>/dev/null',
        'PATH=/usr/local/bin:$PATH; rm -rf "$OUT"',
        `rm -rf "\${X:-/tmp/foo}" "\${Y:-dist}"`,
        `curl https://x.dev/a/b -o a; tr '/' '-' < a > b; rm "$OUT"`,
        `sed -i '' '/x/d' a.txt; rm "$OUT"`,
        `rm -rf "$OUT"/dist '$X'/a "\${OUT}/dist" \${OUT%/}/x`,
        `rm -rf "$(cat out.txt)/dist" $(cat out.txt)/x "$OUT"/*`,
      ],
      AUTO,
    );
    check(
      ["foreach ($d in Get-ChildItem dist) { Remove-Item -Recurse $d.FullName }"],
      AUTO,
      windows,
    );
  });
});

describe("sed with an empty word after -i", () => {
  it("counts the word after it as a file where GNU's sed edits it", () => {
    check(
      [
        "sed -n -i '' /etc/hosts",
        "sed -ni '' /etc/hosts",
        "sed --quiet -i '' /etc/hosts",
        "sed -i '' /etc/hosts",
        "sed -n -i '' /etc/hosts a.txt",
      ],
      ASKS,
    );
    check(["sed -i '' '/x/d' a.txt", "sed -n -i '' p a.txt"], RUNS);
  });
});

describe("the system temp folders", () => {
  it("ask at Full about the app's own files there, by any of their names", () => {
    const names = [
      ...["harden-tmp-abc", "harden-push-x", "codeden-mcp-x", "codeden-opencode-x"],
      ...["codeden-index-x", "codeharden-vercel-recipe-x", "secure-foundation-x", "connections-x"],
      ...["HARDEN~1", "CODEDE~1", "{a,harden-tmp-abc}", "{a,b/../../etc}", "{1..3}", "h*", "*"],
    ];
    check(
      names.map((name) => `rm -rf /tmp/${name}`),
      ASKS,
    );
    check(["rm -rf /tmp/build-cache", "rm -rf /tmp/{a,b}", "rm -rf /tmp/build-*"], AUTO);
  });

  it("ask at Full about a move out of a place that isn't an ordinary one", () => {
    check(
      [
        "mv /tmp/harden-tmp-abc /tmp/x",
        "mv /tmp/codeden-mcp-a/x /tmp/y",
        "mv -t /tmp /tmp/harden-tmp-abc",
        "mv /opt/x /tmp/x",
        'mv /opt/x "$OUT"',
      ],
      ASKS,
    );
    check(["mv /tmp/a /tmp/b", "mv a.txt /tmp/b", 'mv a.txt "$OUT"'], AUTO);
    check(["mv /tmp/a .", "cp /tmp/harden-tmp-abc/x ."], RUNS);
    const own = { ...windows, sessionTemp: ["D:\\work\\repo\\.tmp"] };
    const temp = "C:\\Users\\me\\AppData\\Local\\Temp";
    check(
      [`Remove-Item -Recurse ${temp}\\HARDEN~1`, `Move-Item ${temp}\\harden-tmp-a ${temp}\\b`],
      ASKS,
      own,
    );
    check([`Remove-Item -Recurse ${temp}\\foo`], AUTO, own);
  });

  it.skipIf(process.platform === "win32")("don't count a path that leads out of them", () => {
    const links: Record<string, string> = {
      "/tmp/out": "/etc",
      "/tmp/own": "/tmp/harden-tmp-abc",
      "/tmp/near": "/tmp/a",
    };
    const restore = lookWith((at) => {
      const target = links[at];
      return target === undefined ? { kind: "entry" } : { kind: "link", target };
    });
    try {
      const ctx = { ...posix, platform: process.platform };
      const inTemp = (path: string) => inSystemTemp(path, ctx);
      expect(["/tmp/a/x", "/tmp/near/x"].filter(inTemp)).toHaveLength(2);
      expect(["/tmp/out/x", "/tmp/out", "/tmp/own/x", "/tmp/o*/x"].filter(inTemp)).toEqual([]);
    } finally {
      restore();
    }
  });
});

describe("a path outside the worktree in an inline script", () => {
  it("asks at Full unless it is only text the script writes or replaces", () => {
    check(
      [
        py("for p in ['/usr/local/a', '/usr/local/b']:", "    open(p, 'w').write('x')"),
        py("p = '/usr/local/a'", "q = p", "open(q, 'w').write('x')"),
        py("def f(p):", "    open(p, 'w').write('x')", "f('/usr/local/a')"),
        py("import os", "os.chdir('/usr/local/a')", "open('b', 'w').write('x')"),
        `node -e "process.chdir('/usr/local/a'); require('fs').writeFileSync('b', 'x')"`,
        py("p = '/usr/local/a'", "open(p, encoding='utf8', mode='w').write('x')"),
        py("open('/usr/local/a', encoding='utf8', mode='w').write('x')"),
        py("from pathlib import Path", "d = Path('/opt') / 'a'", "d.write_text('x')"),
        py("import tarfile", "tarfile.open('a').extractall('/opt/a')", "open('b', 'w').write('x')"),
        `node -e "const { writeFileSync: w } = require('fs'); w('/usr/local/a', 'x')"`,
        `node -e "const w = require('fs').writeFileSync; w('/usr/local/a', 'x')"`,
        `ruby -e "['/usr/local/a'].each { |f| File.write(f, 'x') }"`,
        `perl -e 'for my $f ("/usr/local/a") { open(F, ">", $f); print F "x" }'`,
        py(
          "s = '''",
          '"/usr/local/a"',
          "'''",
          "p = s.strip().strip('\"')",
          "open(p, 'w').write('x')",
        ),
        // Stored and written, but used for something else as well.
        py("p = '/usr/local/a'", "open('b', 'w').write(p)", "open(p, 'w').write('x')"),
        py("p = '/usr/local/a'", "open('b', 'w').write(p)", "exec(open('b').read())"),
        py(`p = '/usr/local/a'`, `open(f'{p}', 'w').write(p)`),
        py("def write(p): open(p, 'w')", "class T: pass", "T.write('/usr/local/a')"),
        `ruby -e "x = '/usr/local/a'\n  .tap { |f| File.write(f, 'x') }"`,
      ],
      ASKS,
    );
    // A value filled into a text is code, and so is what stands in it.
    for (const code of [
      `File.write("a", "#{File.write("/usr/local/a", "x")}")`,
      `File.write("a", "#{File.write('/usr/local/a', 'x')}")`,
      `f.write(f"{open('/usr/local/a', 'w')}")`,
    ]) {
      expect(scriptTextUse(code, "/usr/local/a"), code).toBeUndefined();
    }
  });

  it("asks at Auto alone, or not at all, when it is only that", () => {
    check(
      [
        py("x = '/usr/local/bin/x'", "open('a.txt', 'w').write(x)"),
        py("open('a.txt', 'w').write('/usr/local/bin/x')", "import os", "os.remove('b.txt')"),
        `node -e "require('fs').writeFileSync('a.txt', '/usr/local/bin/x')"`,
        `node -e "const p = '/usr/local/bin/x'; require('fs').writeFileSync('a.txt', p)"`,
      ],
      AUTO,
    );
    check(
      [
        py(
          "s = open('a.ts').read()",
          "s = s.replace('''home: \"/home/you\", // don't",
          "''', '''home: `\"/home/other\"`",
          "''')",
          "open('a.ts', 'w').write(s)",
        ),
      ],
      RUNS,
    );
  });

  it("is still only that when its own name takes the replaced text, whatever that text holds", () => {
    const use = (...lines: string[]) => scriptTextUse(lines.join("\n"), "/srv/a");
    for (const name of ["p", "$p", "p$1"]) {
      const kept = `${name} = ${name}.replace('\\\\', '/')`;
      expect(use(`${name} = '/srv/a'`, kept, `f.write(${name})`), name).toBe("text");
      // Another name takes it, or the path goes on past the replacement.
      const other = `q = ${name}.replace('\\\\', '/')`;
      expect(use(`${name} = '/srv/a'`, other, "open(q, 'w')"), name).toBeUndefined();
      expect(use(`${name} = '/srv/a'`, `x${kept}`, `f.write(${name})`), name).toBeUndefined();
      expect(use(`${name} = '/srv/a'`, `\\${kept}`, `f.write(${name})`), name).toBeUndefined();
      expect(use(`${name} = '/srv/a'`, kept, `open(${name}, 'w')`), name).toBeUndefined();
    }
  });

  it("is looked up once: the work grows with the script's length", () => {
    const shapes: ((n: number) => string[])[] = [
      // One path many times, many paths, one name many times, many names, text in one long text.
      (n) => Array.from({ length: n }, () => "f.write('/srv/x')"),
      (n) => Array.from({ length: n }, (_, i) => `f.write('/srv/x${i}')`),
      (n) => ["p = '/srv/x'", ...Array.from({ length: n }, () => "f.write(p)")],
      (n) => Array.from({ length: n }, (_, i) => `p${i} = '/srv/x'\nf.write(p${i})`),
      (n) => [`f.write('''${'"/srv/x" '.repeat(n)}''')`],
      (n) => Array.from({ length: n }, () => `x = "'''`),
    ];
    for (const [i, shape] of shapes.entries()) {
      const work = (n: number) => {
        const code = shape(n).join("\n");
        scriptTextUse(code, "/srv/y");
        for (const [, path] of code.matchAll(/['"](\/srv\/x\d*)/g)) {
          scriptTextUse(code, path as string);
        }
        return scriptWork();
      };
      scriptTextUse("", "/srv/x");
      const once = work(200);
      expect(once, `shape ${i}`).toBeGreaterThan(0);
      expect(work(800), `shape ${i}`).toBeLessThan(5 * once);
    }
  });
});

describe("sign-ins", () => {
  it("aren't touched by a message that names one", () => {
    check(
      [
        'git commit -m "~/.codex/auth.json"',
        'git commit -am "Read ~/.codex/auth.json again"',
        "git commit --amend --message=~/.codex/auth.json",
        "git tag -a v1 -m ~/.codex/auth.json",
        'gh pr create --title "~/.codex/auth.json" --body "~/.claude/.credentials.json"',
        "gh issue comment 3 -b ~/.codex/auth.json",
        'gh release create v1 --notes "~/.config/gh/hosts.yml"',
      ],
      RUNS,
    );
    check(
      [
        "gh pr create --title t --body-file ~/.codex/auth.json",
        "gh issue comment 3 -F ~/.codex/auth.json",
        "gh release create v1 --notes x ~/.codex/auth.json",
        "gh release create v1 -F -b ~/.codex/auth.json",
        "git commit -F ~/.codex/auth.json",
        'git commit -m "$(cat ~/.codex/auth.json)"',
        "cat ~/.codex/auth.json",
      ],
      REFUSED,
    );
  });

  it("aren't touched by a script that only writes or looks for the text", () => {
    check(
      [
        py("open('a.txt', 'w').write('~/.codex/auth.json')"),
        py("x = '~/.npmrc'", "open('a.txt', 'w').write(x)"),
        py("s = open('a').read()", "s = s.replace('~/.codex/auth.json', 'x')"),
        `node -e "require('fs').writeFileSync('a.txt', '/Users/me/.npmrc')"`,
      ],
      AUTO,
    );
    check([py(`s = '''see "~/.codex/auth.json" here'''`, "open('a', 'w').write(s)")], RUNS);
    check([py("s = open('a').read()", "print('~/.codex/auth.json' in s)")], "ask/ask/ask");
    check(
      [py("s = open('a').read()", "n = s.count('/Users/me/.npmrc')", "open('b', 'w').write('x')")],
      ASKS,
    );
    check(
      [
        py("print(open('/Users/me/.codex/auth.json').read())"),
        py("p = '~/.codex/auth.json'", "open('a', 'w').write(open(p).read())"),
        `node -e "require('fs').writeFileSync('/Users/me/.npmrc', 'x')"`,
      ],
      REFUSED,
    );
  });

  it("of the user's own ask while they are set up, and are refused after", () => {
    check(
      [
        "mkdir -p ~/.ssh",
        "chmod 700 ~/.ssh",
        "chmod 600 ~/.ssh/id_x",
        "ssh-keygen -f ~/.ssh/new",
        "touch ~/.npmrc",
        "cp .npmrc ~/.npmrc",
        "mkdir -p ~/.aws",
        "cd ~/.ssh && make keys",
      ],
      ASKS,
    );
    check(
      [
        "echo x > ~/.npmrc",
        "touch a.txt > ~/.npmrc",
        "rm ~/.ssh/id_x",
        "cd ~/.ssh && rm id_x",
        "touch ~/.codex/auth.json",
      ],
      REFUSED,
    );
  });

  it("are refused with the folder that holds them", () => {
    check(
      [
        "rm -rf ~/.aws",
        "rm -rf ~/.kube",
        "rm -rf ~/.docker/",
        "rm -rf ~/.aw*",
        "find ~/.aws -delete",
      ],
      REFUSED,
    );
    check(["Remove-Item -Recurse $HOME\\.aws"], REFUSED, windows);
    check(
      ["rm -rf ~/.aws/cli", "find ~/.docker -name '*.log' -delete", "echo x > ~/.aws/config"],
      ASKS,
    );
  });
});
