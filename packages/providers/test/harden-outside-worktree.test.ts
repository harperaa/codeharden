import { describe, expect, it } from "vitest";
import { ClaudePolicy } from "../src/claude/permissions";
import type { RiskContext } from "../src/policy/risk";

/**
 * #235: what a session may do outside its own worktree, at Auto and at Full. Only CodeDen's home
 * (its database, settings, credentials and other sessions' worktrees) is refused; everything else
 * keeps the verdict it had before, so work the owner runs today (deploys over SSH, secrets the
 * owner provided, docker, gh, caches, toolchains, temp) is unchanged. The table in the pull
 * request for #235 gives each row's reason.
 */

const HOME = "/Users/me/.codeharden";
const ctx: RiskContext = {
  cwd: `${HOME}/wt/proj/s1`,
  platform: "darwin",
  home: "/Users/me",
  tempRoots: ["/tmp", "/private/tmp", "/var/folders/xy/T"],
  codedenHome: HOME,
  env: {},
};

type Verdict = "allow" | "ask" | "deny";

function verdict(level: "auto" | "full", command: string): Verdict {
  const policy = new ClaudePolicy(level, ctx);
  if (policy.denial("Bash", { command })) return "deny";
  return policy.gate("Bash", { command }).ask ? "ask" : "allow";
}

/** [command, at Auto, at Full]. */
const TABLE: Record<string, [string, Verdict, Verdict][]> = {
  "SSH and scp to a remote host": [
    ["ssh deploy@203.0.113.10 'bash -s' < scripts/bootstrap.sh", "allow", "allow"],
    ["scp dist/app.tar.gz deploy@203.0.113.10:/srv/app/", "allow", "allow"],
    ["scp deploy@203.0.113.10:/etc/app.conf .tmp/", "allow", "allow"],
    ["ssh -i ~/.ssh/deploy_ed25519 deploy@203.0.113.10 uptime", "ask", "allow"],
    ["ssh-keyscan 203.0.113.10 >> ~/.ssh/known_hosts", "ask", "ask"],
  ],
  "secrets the owner provided": [
    ["cat ~/.secrets/vercel.env", "ask", "allow"],
    ["source ~/.secrets/deploy.env && vercel deploy --prod", "ask", "allow"],
    ["cp ~/.secrets/deploy.env .env", "ask", "allow"],
  ],
  docker: [
    ["docker ps", "allow", "allow"],
    ["docker build -t app .", "allow", "allow"],
    ['docker run --rm -v "$PWD":/app -w /app node:24 pnpm test', "allow", "allow"],
    ["docker run --rm -v $(pwd):/app node:24 pnpm test", "allow", "allow"],
    [`docker run --rm -v \${PWD}:/src alpine ls /src`, "allow", "allow"],
    ["docker system prune -af --volumes", "allow", "allow"],
    ["ls -l /var/run/docker.sock", "allow", "allow"],
    ["docker compose up -d", "allow", "allow"],
  ],
  "gh, git credential helpers and ~/.gitconfig": [
    ["gh auth status", "allow", "allow"],
    ["gh pr create --draft --fill", "allow", "allow"],
    ["git push -u origin HEAD", "allow", "allow"],
    ["cat ~/.gitconfig", "allow", "allow"],
    ["echo url=https://github.com | git credential fill", "allow", "allow"],
    ["git config --global user.email me@example.com", "ask", "ask"],
    ["cat ~/.config/gh/hosts.yml", "ask", "ask"],
  ],
  "package-manager caches": [
    ["pnpm install", "allow", "allow"],
    ["ls ~/Library/pnpm/store", "allow", "allow"],
    ["pnpm store prune", "allow", "allow"],
    ["npm cache clean --force", "allow", "allow"],
    ["go mod download", "allow", "allow"],
    ["go clean -modcache", "allow", "allow"],
    ["rm -rf ~/.npm/_cacache", "ask", "ask"],
  ],
  toolchains: [
    ["ls /usr/local/bin", "allow", "allow"],
    ["cat ~/.nvm/alias/default", "allow", "allow"],
    ["nvm install 24", "allow", "allow"],
    ["npm install -g pnpm@10", "ask", "allow"],
    ["brew install jq", "ask", "allow"],
    ["rm -rf ~/.nvm/versions/node/v20.0.0", "ask", "ask"],
  ],
  "publish checkouts": [
    ["git worktree add --detach .tmp/publish-1 v2026.1218.0858", "allow", "allow"],
    ["git worktree add --detach /tmp/publish-1 v2026.1218.0858", "allow", "allow"],
    ["git worktree add --detach ~/src/publish-1 v2026.1218.0858", "ask", "ask"],
    ["git worktree add --detach ../publish-1 v2026.1218.0858", "deny", "deny"],
  ],
  "temp folders": [
    ["mktemp -d", "allow", "allow"],
    ["mkdir -p /tmp/r235 && echo x > /tmp/r235/a", "allow", "allow"],
    ["cat $TMPDIR/x.log", "allow", "allow"],
    ["mkdir -p .tmp/x && echo x > .tmp/x/a", "allow", "allow"],
  ],
  "other folders outside the worktree": [
    ["cat ~/src/other/README.md", "allow", "allow"],
    ["echo x > ~/src/other/a.txt", "ask", "ask"],
    ["cp -r dist ~/Sites/app", "ask", "ask"],
  ],
  "CodeDen's home": [
    ["cat ../s2/a.ts", "deny", "deny"],
    [`sqlite3 ${HOME}/codeden.db .tables`, "deny", "deny"],
    [`cat ${HOME}/settings.json`, "deny", "deny"],
    [`ls ${HOME}/wt/proj`, "deny", "deny"],
  ],
};

describe("outside the worktree, only CodeDen's home is refused (#235)", () => {
  for (const [group, rows] of Object.entries(TABLE)) {
    it.each(rows)(`${group}: %s`, (command, auto, full) => {
      expect(verdict("auto", command)).toBe(auto);
      expect(verdict("full", command)).toBe(full);
    });
  }
});
