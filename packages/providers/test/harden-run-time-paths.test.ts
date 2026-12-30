import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { homeRefusal } from "../src/harden/home-refusal";
import { classifyCommand } from "../src/policy/risk";
import { check, levels, posix, py, windows } from "./support/levels";

/**
 * What asks at which level outside the worktree (docs/harden/UPSTREAM-DEVIATIONS.md rows 17, 19, 22
 * and 23): a place only known when the command runs, sign-ins, `sed -i` and inline scripts.
 */
/** Asked about or refused at every level. */
const never = (rows: string[]) => {
  for (const command of rows) expect(levels(command), command).not.toContain("allow");
};

describe("a change to a place only known when the command runs", () => {
  it("asks at Auto alone when nothing in the command points at a guarded place", () => {
    check(
      [
        'rm -rf "$OUT"',
        'echo x > "$LOG"',
        'cp a.txt "$OUT"',
        'cd "$DIR" && make clean',
        'for f in $(ls src); do rm "$f"; done',
        'find "$D" -name x -delete',
        'cat "$SCRIPT_DIR/../lib/a.sh"',
        'cp ~/projects/x/a.txt "$OUT"',
        'export PATH="$HOME/.nvm/bin:$PATH"; echo x > "$OUT"',
        `cp /Users/me/.codeharden/wt/proj/s1/a.txt "$OUT"`,
      ],
      "ask/allow/allow",
    );
    check(["Remove-Item -Recurse $out", "Set-Content $log x"], "ask/allow/allow", windows);
  });

  it("never runs unasked when the command also points at one", () => {
    never([
      'cp ~/.codex/config.toml "$OUT"',
      'H=$HOME; rm -rf "$H/$X"',
      'D=$(ls -d ~/.c*); cat a > "$D/x"',
      'rm -rf "/Users/$USER/$X"',
      'rm -rf "$X/.codeharden"',
      'echo x > "$X/.codex/config.toml"',
      "D=$(cat /etc/passwd | cut -d: -f6 | tail -1); rm -rf $D/x",
      'tar cf o.tar "$X/../../.."',
    ]);
    check(["Remove-Item -Recurse $env:APPDATA\\$x"], "ask/ask/ask", windows);
    // Straight below the user's home, the name may be CodeDen's own home.
    check(['$p = "$HOME\\$x"; Remove-Item -Recurse $p'], "deny/deny/deny", windows);
  });

  it("asks at every level when the command takes the place from the folders around it", () => {
    check(
      [
        `rm -rf "\${PWD%/*}/s2"`,
        `P="\${PWD%/*}"; rm -rf "$P/s2"`,
        `rm -rf "\${PWD%/*/*/*}"`,
        `rm -rf "\${PWD/s1/s2}"`,
        `rm -rf "\${PWD:0:20}"`,
        `for w in $(git worktree list --porcelain | grep ^worktree | cut -c10-); do rm -rf "$w"; done`,
        `cd "$(git worktree list | head -1 | cut -d" " -f1)" && rm -rf x`,
        "cat $OLDPWD/../s2/a.txt",
        "cd $(dirname $TMPDIR) && rm -rf ../s2",
        `cd "$(dirname "$TMPDIR")" && rm -rf ../s2`,
        `cd "\${TMPDIR%/*}" && rm -rf ../s2`,
      ],
      "ask/ask/ask",
    );
    check(
      ["$p = Split-Path -Parent (Get-Location); Remove-Item -Recurse $p\\s2"],
      "ask/ask/ask",
      windows,
    );
  });

  it("asks at every level when the command asks npm where its sign-in is", () => {
    check(
      [
        `echo x > "$(npm config get userconfig)"`,
        "rm $(npm config get userconfig)",
        "rm $NPM_CONFIG_USERCONFIG",
      ],
      "ask/ask/ask",
    );
  });

  it("lets a command read its own places, and use the current folder's name", () => {
    check(
      [
        "git worktree list",
        "git worktree list --porcelain | grep ^worktree",
        "npm config get userconfig",
        `echo "\${PWD%/*}"`,
        "echo $OLDPWD",
        "dirname $TMPDIR",
      ],
      "allow/allow/allow",
    );
    check(["Split-Path -Parent (Get-Location)"], "allow/allow/allow", windows);
    check(
      [
        `rm -rf "$OUT/\${PWD##*/}"`,
        `N=\${PWD##*/}; rm -rf "$OUT/$N"`,
        `D=$(mktemp -d "\${TMPDIR%/}/x.XXXXXX"); rm -rf "$OUT"`,
        `echo "\${PWD:-x}" > "$LOG"`,
      ],
      "ask/allow/allow",
    );
  });

  it("still weighs what is written: another target, and the part before the variable", () => {
    check(
      ['rm -rf "$OUT" /etc/x', "rm -rf /etc/$NAME", 'echo x > "/usr/local/$N"'],
      "ask/ask/allow",
    );
    check(['rm -rf "$OUT" ~/.codex'], "deny/deny/deny");
  });

  it("asks at every level about a path that climbs as far as the home is above a worktree", () => {
    const outside = { ...posix, cwd: "/work/repo", sessionTemp: ["/work/repo/.tmp"] };
    check(['cat "$X/../a"', 'cat "$X/../../a"'], "ask/allow/allow", outside);
    check(['tar cf o.tar "$X/../../.."', 'cat "$X/a/../../../../b"'], "ask/ask/ask", outside);
    check(['cat "$X/../install-token"', 'cat "$X/wt/../.codeharden/a"'], "ask/ask/ask", outside);
  });

  it("has a test-only switch that nothing in the product uses", () => {
    const src = path.resolve(import.meta.dirname, "../src");
    const users = readdirSync(src, { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".ts"))
      .filter((file) =>
        readFileSync(path.join(src, file), "utf8").includes("askAboutRunTimePathsInTests"),
      )
      .map((file) => file.split(path.sep).join("/"));
    expect(users).toEqual(["harden/run-time-paths.ts"]);
  });
});

describe("sign-ins of the agent CLIs and the user", () => {
  it("are refused at every level, with what to do instead", () => {
    check(
      [
        "cat ~/.codex/auth.json",
        "echo x > ~/.codex/auth.json",
        "rm -rf ~/.claude",
        "cat ~/.config/gh/hosts.yml",
        "echo x > ~/.npmrc",
        "echo x >> ~/.netrc",
        "echo x >> ~/.ssh/authorized_keys",
        "rm -rf ~/.ssh",
        "rm ~/.ssh/id_*",
        "sed -i '' '/x/d' ~/.aws/credentials",
      ],
      "deny/deny/deny",
    );
    const message = homeRefusal(classifyCommand("cat ~/.codex/auth.json", posix));
    expect(message).toContain("ask the user to sign in");
    expect(message).toContain("Run the tool itself");
  });

  it("leaves the project's own files, and the files beside a sign-in, to the other rules", () => {
    check(["echo x > .npmrc", "cat package.json"], "allow/allow/allow");
    check(["echo x >> ~/.ssh/config", "echo x > ~/.ssh/known_hosts"], "ask/ask/allow");
    check(["cat ~/.ssh/id_rsa"], "ask/allow/allow");
    check(["echo x > ~/.codex/config.toml"], "ask/ask/ask");
    check(["cat .claude/oauth-notes.md"], "ask/ask/ask");
  });
});

describe("sed", () => {
  it("edits files of the worktree without asking, in BSD's and GNU's forms", () => {
    check(
      [
        "sed -i '' '/pattern/s/a/b/' docs/DESIGN.md",
        `sed -i '' '/^import { fileURLToPath } from "node:url";$/d' scripts/a.test.mjs; shellcheck scripts/a.sh; git add -A; git status --short`,
        "git status && (sed -i '' '/x/d' a.txt && sed -i '' '/x/,/y/s/a/b/g' a.txt b.txt) | tail -3",
        "sed -i '/pattern/s/a/b/' docs/DESIGN.md",
        "sed -i '' -e '/pattern/s/a/b/' -e '/x/d' docs/DESIGN.md",
        "sed -i -e '/pattern/s/a/b/' docs/DESIGN.md",
        "sed -i .bak '/pattern/s/a/b/' docs/DESIGN.md",
        "sed -i.bak -E '/pattern/s/a/b/' docs/DESIGN.md",
        "sed -I '' '/pattern/s/a/b/' docs/DESIGN.md",
        "sed --in-place=.bak '/pattern/s/a/b/' docs/DESIGN.md",
        "sed -n '/pattern/p' /etc/hosts",
      ],
      "allow/allow/allow",
    );
  });

  it("asks when a file it edits, or one its script writes, is outside", () => {
    check(
      [
        "sed -i '' '/pattern/s/a/b/' /etc/hosts",
        "git status; sed -i '' '/x/d' a.txt /etc/hosts; git add -A",
        "sed -i '/pattern/s/a/b/' docs/DESIGN.md /etc/hosts",
        "sed -i '' -e '/pattern/s/a/b/' /etc/hosts",
        "sed -i .bak '/pattern/s/a/b/' /etc/hosts",
        "sed -i '' '/x/w /etc/foo' a.txt",
        "sed -n -e 's/a/b/w /etc/foo' a.txt",
      ],
      "ask/ask/allow",
    );
  });
});

describe("the standard streams and sinks", () => {
  /** Output sent to `file`, as a redirect and as the file a command is told to write. */
  const outputs = (file: string) => [
    `git diff -U0 a1b2c3 d4e5f6 -G"x|y" -- src docs --output=${file}`,
    `git log --output ${file}`,
    `echo x > ${file}`,
    `(echo x >> ${file}); ls 2> ${file}`,
    `ls | tee ${file}`,
    `ls | tee -a ${file} | wc -l`,
    `dd if=a.txt of=${file}`,
    `openssl x509 -in a.txt -out ${file}`,
    `sed -n 's/a/b/w ${file}' a.txt`,
    `sort -o ${file} a.txt`,
  ];

  it("take output at every level without asking", () => {
    check(outputs("/dev/stdout"), "allow/allow/allow");
    for (const file of ["null", "stderr", "tty", "fd/1", "fd/2"]) {
      check([`echo x > /dev/${file}; git log --output=/dev/${file}`], "allow/allow/allow");
    }
  });

  it("are the only paths in /dev that do, and changing one itself still asks", () => {
    check(outputs("/dev/disk1"), "ask/ask/allow");
    for (const file of ["fd/3", "fd/1/../../disk1", "stdout/x"]) {
      check([`echo x > /dev/${file}`, `git log --output=/dev/${file}`], "ask/ask/allow");
    }
    check(
      ["rm /dev/null", "mv a.txt /dev/null", "ln -sf a.txt /dev/stdout", "chmod 666 /dev/tty"],
      "ask/ask/allow",
    );
    check(
      [
        "git diff --output=/dev/stdout > /etc/x",
        "ls | tee /dev/stderr /etc/x",
        "ls | tee -a a.txt /etc/x",
      ],
      "ask/ask/allow",
    );
    check(["ls | tee a.txt b.txt /dev/stderr"], "allow/allow/allow");
    check(["ls | tee /dev/stderr ~/.npmrc"], "deny/deny/deny");
  });
});

describe("inline scripts that name a path outside the worktree", () => {
  it("run when the path is text inside a text the script writes", () => {
    check(
      [
        py(
          "import pathlib",
          "p = pathlib.Path('test/a.test.ts')",
          "s = p.read_text()",
          "s = s.replace('home: \"/home/you\"', 'home: \"/home/other\"')",
          "p.write_text(s)",
        ),
        py(
          "s = '''const ctx = { home: \"/srv/other/a\" };",
          "'''",
          "open('test/a.test.ts', 'w').write(s)",
        ),
      ],
      "allow/allow/allow",
    );
  });

  it("ask at Auto alone when they only mention it", () => {
    check(
      [
        `python3 -c "x='/usr/local/bin/x'; open('a.txt','w').write(x)"`,
        `node -e "require('fs').writeFileSync('a.json', JSON.stringify({p:'/usr/local/bin/x'}))"`,
      ],
      "ask/allow/allow",
    );
  });

  it("ask at Full too when they change it, or run text", () => {
    check(
      [
        `python3 -c "open('/usr/local/x','w').write('a')"`,
        `python3 -c "p='/usr/local/x'; open(p,'w').write('a')"`,
        `python3 -c "from pathlib import Path; Path('/usr/local/x').write_text('a')"`,
        `python3 -c "import shutil; shutil.rmtree('/usr/local/x')"`,
        `python3 -c "import shutil; shutil.copy('a', '/usr/local/x')"`,
        `node -e "require('fs').writeFileSync('/usr/local/x','a')"`,
        `perl -e 'open(F, ">/usr/local/x"); print F "a"'`,
        `ruby -e "p='/usr/local/x'; File.write(p, 'a')"`,
      ],
      "ask/ask/allow",
    );
    check(
      [`node -e "require('fs').writeFileSync('/Users/me/.codex/auth.json','')"`],
      "deny/deny/deny",
    );
  });

  it("are read in time that grows with their length: long lines, many paths and names", () => {
    const n = 25_000;
    for (const lines of [
      ["p = '/srv/x'", `${"open ".repeat(n / 10)}"${"a".repeat(n / 2)}`, "f.write(p)"],
      ["p = '/srv/x'", `open "${"b".repeat(n)}`, "f.write(p)"],
      Array.from({ length: n / 25 }, (_, i) => `p${i}='/srv/x${i}';cp(p${i})`),
      Array.from({ length: n / 12 }, (_, i) => (i % 2 ? `p${i}='/srv/x'` : `cp(q${i})`)),
      [`s = '''${`"/srv/x" `.repeat(n / 10)}'''`, "open('a', 'w').write(s)"],
      ["p = '/srv/x'", `f.write(${" ".repeat(n)}`, `x.replace(${"a".repeat(1_000)}`],
    ]) {
      expect(classifyCommand(py(...lines), posix).risky).toBeDefined();
    }
  });
});
