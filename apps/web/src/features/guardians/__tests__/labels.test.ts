import { describe, expect, it } from "vitest";
import { dobLooksUnknown } from "../labels";

describe("dobLooksUnknown", () => {
  it("treats blank, null and junk as unknown", () => {
    for (const v of [null, undefined, "", "  ", "n/a", "2001", "31/02/2001", "2001-13-01"]) {
      expect(dobLooksUnknown(v)).toBe(true);
    }
  });
  it("accepts the common formats", () => {
    for (const v of ["2004-05-17", "2004-05-17T00:00:00.000Z", "17/05/2004", "17-05-2004", "17.05.2004"]) {
      expect(dobLooksUnknown(v)).toBe(false);
    }
  });
});
