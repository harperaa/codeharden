import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { projectFactoryRoutes } from "../src/routes/factory";
import { errorResponse } from "../src/routes/validate";
import type { AppServices } from "../src/services/container";

describe("saving the vision from the editor", () => {
  it("never replaces a change the editor hasn't seen", async () => {
    let file: string | null = null;
    const read = () => ({ exists: file !== null, contents: file ?? "template" });
    const factory = {
      vision: read,
      putVision: async (_id: string, contents: string) => {
        file = contents;
        return read();
      },
    };
    const app = new Hono().route("/", projectFactoryRoutes({ factory } as unknown as AppServices));
    app.onError((error, c) => errorResponse(error, c));
    const save = async (body: object) => {
      const res = await app.request("/p1/vision", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      return res.status;
    };
    expect(await save({ contents: "one", expected: null })).toBe(200);
    // Somebody else created it, or changed it, since the editor loaded it.
    expect(await save({ contents: "two", expected: null })).toBe(409);
    file = "theirs";
    expect(await save({ contents: "two", expected: "one" })).toBe(409);
    expect(file).toBe("theirs");
    expect(await save({ contents: "two", expected: "theirs" })).toBe(200);
    expect(file).toBe("two");
  });
});
