import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { fakeAcp, permission } from "./support/fake-acp";

const acp = fakeAcp();
const { logged, open } = acp;

describe("Cursor session over ACP", () => {
  it("keeps read-only roles in agent mode, also when resumed from ask: CodeDen's tools run, edits and checks are refused", async () => {
    const dir = acp.dir;
    const { session, reader } = await open(
      [
        permission({
          toolCallId: "m1",
          kind: "other",
          title: "codeden: ask_pm",
          rawInput: { server: "codeden", tool: "ask_pm" },
        }),
        permission({
          toolCallId: "e1",
          kind: "edit",
          title: "Edit a.ts",
          locations: [{ path: join(dir, "a.ts") }],
        }),
        permission({
          toolCallId: "c1",
          kind: "execute",
          title: "pnpm test",
          rawInput: { command: "pnpm test" },
        }),
      ],
      {
        role: "orchestrator",
        readOnly: true,
        resumeToken: "sess-old",
        env: { FAKE_ACP_MODE: "ask" },
        mcpServers: [
          {
            transport: "http",
            name: "codeden",
            url: "http://127.0.0.1:4000/mcp",
            headers: { Authorization: "Bearer test" },
            trusted: true,
          },
        ],
      },
    );
    reader.answer = () => {
      throw new Error("read-only roles never ask");
    };
    await session.setAutonomy?.("read_only");
    await reader.turn("Coordinate");

    expect(logged("session/set_mode").map((m) => m.params.modeId)).toEqual(["agent"]);
    const answers = logged("answer:session/request_permission");
    expect(answers.map((m) => m.params.outcome)).toEqual([
      { outcome: "selected", optionId: "allow-once" },
      { outcome: "selected", optionId: "reject-once" },
      { outcome: "selected", optionId: "reject-once" },
    ]);
    expect(answers[0]?.params._meta).toBeUndefined();
    expect(answers[1]?.params._meta).toEqual({
      reason: "This session is read-only: it cannot edit files. Act through CodeDen tools instead.",
    });
    expect(answers[2]?.params._meta).toEqual({
      reason: expect.stringMatching(/^This session is read-only:/),
    });
  });
});
