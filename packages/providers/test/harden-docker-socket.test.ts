import { afterEach, describe, expect, it } from "vitest";
import { ClaudePolicy } from "../src/claude/permissions";
import { readComposeWith } from "../src/harden/docker-socket";
import type { RiskContext } from "../src/policy/risk";

/**
 * #235: a container given the Docker socket asks at Auto; Full runs it, as before
 * (`src/harden/docker-socket.ts`). Plain docker and compose commands keep their verdict exactly, so
 * deployment sessions don't stop.
 */

const WT = "/Users/me/code/app";
const ctx: RiskContext = {
  cwd: WT,
  platform: "darwin",
  home: "/Users/me",
  tempRoots: ["/tmp", "/private/tmp"],
  codedenHome: "/Users/me/.codeharden",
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
  "plain docker and compose: unchanged": [
    ["docker ps", "allow", "allow"],
    ["docker build -t app .", "allow", "allow"],
    ["docker buildx build --platform linux/amd64 -t app:1 --push .", "allow", "allow"],
    ['docker run --rm -v "$PWD":/app -w /app node:24 pnpm test', "allow", "allow"],
    ["docker run --rm -v $(pwd):/app node:24 pnpm test", "allow", "allow"],
    [`docker run --rm -v \${PWD}:/src alpine ls /src`, "allow", "allow"],
    ['docker run --rm -v "$PWD"/data:/data alpine ls /data', "allow", "allow"],
    ["docker run -d -p 8080:80 --name web nginx", "allow", "allow"],
    ["docker run --rm -v pgdata:/var/lib/postgresql/data postgres:17", "allow", "allow"],
    ["docker run --rm --mount type=volume,src=cache,dst=/cache alpine true", "allow", "allow"],
    ["docker compose up -d", "allow", "allow"],
    ["docker compose up -d --build web", "allow", "allow"],
    ["docker compose down -v", "allow", "allow"],
    ["docker compose logs -f web", "allow", "allow"],
    ["docker compose exec web sh -c 'pnpm migrate'", "allow", "allow"],
    ["docker-compose up -d", "allow", "allow"],
    ["docker system prune -af --volumes", "allow", "allow"],
    ["ls -l /var/run/docker.sock", "allow", "allow"],
    ["docker -H unix:///var/run/docker.sock ps", "allow", "allow"],
    ["DOCKER_HOST=unix:///var/run/docker.sock docker ps", "allow", "allow"],
  ],
  "the socket mounted into a container: asks at Auto": [
    ["docker run --rm -v /var/run/docker.sock:/var/run/docker.sock docker:cli ps", "ask", "allow"],
    ["docker run --volume=/var/run/docker.sock:/var/run/docker.sock:ro img", "ask", "allow"],
    [
      "docker run --mount type=bind,source=/var/run/docker.sock,target=/var/run/docker.sock img",
      "ask",
      "allow",
    ],
    ["docker run --mount=type=bind,src=/run/docker.sock,dst=/sock img", "ask", "allow"],
    ["docker run -v ~/.docker/run/docker.sock:/var/run/docker.sock img", "ask", "allow"],
    ["docker run -v $SOCK:/var/run/docker.sock img", "ask", "allow"],
    ["docker create -v /var/run/docker.sock:/var/run/docker.sock img", "ask", "allow"],
    ["docker container run -v /var/run/docker.sock:/sock img", "ask", "allow"],
    ["podman run -v /run/podman/podman.sock:/run/podman/podman.sock img", "ask", "allow"],
    [
      "docker service create --mount type=bind,src=/var/run/docker.sock,dst=/var/run/docker.sock img",
      "ask",
      "allow",
    ],
    ["docker compose run -v /var/run/docker.sock:/var/run/docker.sock web", "ask", "allow"],
    ['bash -c "docker run -v /var/run/docker.sock:/var/run/docker.sock img"', "ask", "allow"],
  ],
  "a folder holding the socket mounted into a container: asks at Auto": [
    ["docker run -v /var/run:/var/run img", "ask", "allow"],
    ["docker run -v /:/host img", "ask", "allow"],
    ["docker run -v ~:/home/me img", "ask", "allow"],
    ["docker run -v /run/user/1000:/run/user/1000 img", "ask", "allow"],
  ],
  "DOCKER_HOST at the socket inside a container: asks at Auto": [
    ["docker run -e DOCKER_HOST=unix:///var/run/docker.sock img", "ask", "allow"],
    ["docker exec -e DOCKER_HOST=unix:///var/run/docker.sock web docker ps", "ask", "allow"],
  ],
};

describe("a container given the Docker socket (#235)", () => {
  for (const [group, rows] of Object.entries(TABLE)) {
    it.each(rows)(`${group}: %s`, (command, auto, full) => {
      expect(verdict("auto", command)).toBe(auto);
      expect(verdict("full", command)).toBe(full);
    });
  }
});

describe("compose files (#235)", () => {
  let restore: (() => void) | undefined;
  afterEach(() => {
    restore?.();
    restore = undefined;
  });

  /** The disk holds `files` (path in the worktree → text) and nothing else. */
  function disk(files: Record<string, string>): void {
    restore = readComposeWith((file) => {
      const name = file.startsWith(`${WT}/`) ? file.slice(WT.length + 1) : undefined;
      return name !== undefined && files[name] !== undefined ? files[name] : "missing";
    });
  }

  const PLAIN =
    'services:\n  web:\n    image: nginx\n    volumes:\n      - ./site:/usr/share/nginx/html\n      - data:/data\n    ports:\n      - "8080:80"\n';
  const SOCKET =
    "services:\n  agent:\n    image: ci\n    volumes:\n      - /var/run/docker.sock:/var/run/docker.sock\n";

  /** [files on disk, command, at Auto, at Full]. */
  const ROWS: [Record<string, string>, string, Verdict, Verdict][] = [
    [{ "compose.yaml": PLAIN }, "docker compose up -d", "allow", "allow"],
    [{ "compose.yaml": PLAIN }, "docker compose down", "allow", "allow"],
    [{ "compose.yaml": SOCKET }, "docker compose up -d", "ask", "allow"],
    [{ "compose.yaml": SOCKET }, "docker compose logs -f agent", "allow", "allow"],
    [{ "compose.yaml": SOCKET }, "docker compose exec agent sh", "allow", "allow"],
    [{ "docker-compose.yml": SOCKET }, "docker-compose up", "ask", "allow"],
    [
      { "compose.yaml": PLAIN, "compose.override.yaml": SOCKET },
      "docker compose up",
      "ask",
      "allow",
    ],
    [{ "deploy/prod.yml": SOCKET }, "docker compose -f deploy/prod.yml up -d", "ask", "allow"],
    [{ "deploy/compose.yaml": SOCKET }, "cd deploy && docker compose up -d", "ask", "allow"],
    [{ "compose.yaml": SOCKET }, "docker stack deploy -c compose.yaml app", "ask", "allow"],
    [
      {
        "compose.yaml":
          "services:\n  a:\n    volumes:\n      - type: bind\n        source: /var/run\n        target: /host-run\n",
      },
      "docker compose up",
      "ask",
      "allow",
    ],
    [
      {
        "compose.yaml":
          "services:\n  a:\n    environment:\n      DOCKER_HOST: unix:///var/run/docker.sock\n",
      },
      "docker compose up",
      "ask",
      "allow",
    ],
    [
      { "compose.yaml": "services:\n  a:\n    volumes:\n      - /:/host:ro\n" },
      "docker compose up",
      "ask",
      "allow",
    ],
    [
      {
        "compose.yaml":
          "services:\n  a:\n    volumes:\n      # - /var/run/docker.sock:/var/run/docker.sock\n      - ./x:/x\n",
      },
      "docker compose up",
      "allow",
      "allow",
    ],
    // A file that isn't read (outside the worktree, or the input) can't be checked.
    [{}, "docker compose -f ~/deploy/compose.yml up -d", "ask", "allow"],
    [{}, "docker compose -f - up", "ask", "allow"],
  ];

  it.each(ROWS)("%j: %s", (files, command, auto, full) => {
    disk(files);
    expect(verdict("auto", command)).toBe(auto);
    expect(verdict("full", command)).toBe(full);
  });

  it("doesn't read a compose file that is too large or a link", () => {
    restore = readComposeWith(() => "unreadable");
    expect(verdict("auto", "docker compose up -d")).toBe("ask");
    expect(verdict("full", "docker compose up -d")).toBe("allow");
  });
});
