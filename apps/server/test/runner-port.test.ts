import { describe, expect, it } from "vitest";
import { toServiceError } from "../src/services/runner-port";

describe("runner command error mapping", () => {
  it("maps an invalid git push remote to a bad request", () => {
    const error = toServiceError(
      Object.assign(new Error("A remote or branch cannot start with -"), {
        code: "invalid_remote",
      }),
    );

    expect(error.status).toBe(400);
    expect(error.code).toBe("invalid_remote");
    expect(error.message).toContain("cannot start with -");
  });
});
