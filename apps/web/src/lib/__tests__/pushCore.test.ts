import { describe, expect, it } from "vitest";
import { isTestId, parsePushPayload, safeUrl, withNotificationId } from "../../../worker/push-core";

const origin = "https://campusgate.example";

describe("parsePushPayload", () => {
  it("parses a v1 payload", () => {
    const p = parsePushPayload(JSON.stringify({ v: 1, id: "n1", t: "Title", b: "Body", u: "/student", c: "FEES", p: "h", ts: 5 }));
    expect(p).toMatchObject({ id: "n1", title: "Title", body: "Body", url: "/student", category: "FEES", priority: "h", ts: 5 });
  });
  it("falls back for invalid JSON, wrong version, empty and missing data", () => {
    for (const raw of ["not json", JSON.stringify({ v: 2, t: "x" }), JSON.stringify({ v: 1 }), "", null, undefined]) {
      const p = parsePushPayload(raw as any);
      expect(p.title).toBe("CampusGate");
      expect(p.body).toBe("You have a new notification");
      expect(p.url).toBe("/");
    }
  });
  it("coerces unknown priority to n", () => {
    expect(parsePushPayload(JSON.stringify({ v: 1, t: "a", p: "zzz" })).priority).toBe("n");
  });
});

describe("safeUrl", () => {
  it("resolves same-origin relative paths", () => {
    expect(safeUrl("/student/history", origin)).toBe(`${origin}/student/history`);
  });
  it("rejects other origins and protocol-relative URLs", () => {
    expect(safeUrl("https://evil.com/x", origin)).toBe(`${origin}/`);
    expect(safeUrl("//evil.com/x", origin)).toBe(`${origin}/`);
    expect(safeUrl("javascript:alert(1)", origin)).toBe(`${origin}/`);
  });
  it("returns root for empty input", () => {
    expect(safeUrl(undefined, origin)).toBe(`${origin}/`);
    expect(safeUrl("", origin)).toBe(`${origin}/`);
  });
});

describe("withNotificationId", () => {
  it("appends nid and keeps existing query params", () => {
    expect(withNotificationId(`${origin}/notices/n1?x=1`, "abc")).toBe(`${origin}/notices/n1?x=1&nid=abc`);
  });
  it("leaves the URL alone for empty ids, test ids and unparsable URLs", () => {
    expect(withNotificationId(`${origin}/`, "")).toBe(`${origin}/`);
    expect(withNotificationId(`${origin}/`, "test-123")).toBe(`${origin}/`);
    expect(withNotificationId("not a url", "abc")).toBe("not a url");
  });
});

describe("isTestId", () => {
  it("matches only the test- prefix", () => {
    expect(isTestId("test-1")).toBe(true);
    expect(isTestId("n-test-1")).toBe(false);
    expect(isTestId(null)).toBe(false);
  });
});
