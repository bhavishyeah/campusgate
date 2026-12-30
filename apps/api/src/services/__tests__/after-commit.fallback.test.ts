import { describe, expect, it, vi } from "vitest";

// Many API suites mock @campusgate/db with partial factories where reading a
// missing export throws. The wrapper must then run the callback immediately.
vi.mock("@campusgate/db", () => ({
  privilegedPrisma: {},
  prisma: {},
  withTenant: vi.fn(),
}));

import { runAfterCommit } from "../after-commit.js";

describe("runAfterCommit fallback", () => {
  it("runs immediately when @campusgate/db does not export runAfterCommit", () => {
    const fn = vi.fn();
    expect(() => runAfterCommit({ any: "client" }, fn)).not.toThrow();
    expect(fn).toHaveBeenCalledTimes(1);
  });
});
