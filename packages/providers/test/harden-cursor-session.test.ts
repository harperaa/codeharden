import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { fakeAcp, permission } from "./support/fake-acp";

const acp = fakeAcp();
const { logged, open } = acp;

function promptText(params: Record<string, unknown> | undefined): string {
  const prompt = params?.prompt;
  if (!Array.isArray(prompt)) return "";
  return prompt
    .map((block) => {
      const b = block as { text?: string; content?: { text?: string } };
      return b.text ?? b.content?.text ?? "";
    })
    .join("");
}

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

    // Cursor CLI 2026.11.17 maps that reject to "User rejected". The follow-up prompt is
    // what the model sees with the policy reason, in the same turn.
    expect(logged("session/prompt")).toHaveLength(2);
    const followUp = promptText(logged("session/prompt")[1]?.params);
    expect(followUp).toContain("This session is read-only: it cannot edit files");
    expect(followUp).toContain("policy denial, not a user reject");
    expect(followUp).not.toMatch(/^User rejected$/);
  });

  it("does not follow up a user reject with a policy reason", async () => {
    const { reader } = await open(
      [
        permission({
          toolCallId: "p1",
          kind: "execute",
          title: "git push --force origin main",
          rawInput: { command: "git push --force origin main" },
        }),
      ],
      { autonomy: "supervised" },
    );
    reader.answer = () => ({ kind: "approval", decision: "deny" });
    await reader.turn("Push");
    expect(logged("answer:session/request_permission")[0]?.params._meta).toBeUndefined();
    expect(logged("session/prompt")).toHaveLength(1);
  });
});
