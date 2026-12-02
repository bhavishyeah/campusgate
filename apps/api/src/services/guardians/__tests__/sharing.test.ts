import { describe, expect, it } from "vitest";
import { ageOn, decideSharing, guardianFirstName, maskEmail, parseDob } from "../sharing.js";

const NOW = new Date("2026-06-15T06:00:00Z"); // 11:30 on 15 June in Asia/Kolkata

describe("parseDob", () => {
  it("reads the accepted formats", () => {
    expect(parseDob("2008-02-29")).toEqual({ y: 2008, m: 2, d: 29 });
    expect(parseDob("2008-02-29T00:00:00.000Z")).toEqual({ y: 2008, m: 2, d: 29 });
    expect(parseDob("03/04/2006")).toEqual({ y: 2006, m: 4, d: 3 }); // day first
    expect(parseDob("03-04-2006")).toEqual({ y: 2006, m: 4, d: 3 });
    expect(parseDob("3.4.2006")).toEqual({ y: 2006, m: 4, d: 3 });
  });
  it("rejects calendar-invalid, malformed and empty values", () => {
    for (const v of ["2008-02-30", "31/04/2007", "2009-02-29", "13/13/2005", "2005/01/01", "hello", "", "  ", null, undefined]) {
      expect(parseDob(v as any), String(v)).toBeNull();
    }
  });
});

describe("ageOn", () => {
  it("is exact on the 18th birthday boundary", () => {
    expect(ageOn("2008-06-15", NOW, "Asia/Kolkata")).toBe(18);
    expect(ageOn("2008-06-16", NOW, "Asia/Kolkata")).toBe(17);
    expect(ageOn("2008-06-14", NOW, "Asia/Kolkata")).toBe(18);
  });
  it("uses the institution timezone for the evaluation date", () => {
    const lateUtc = new Date("2026-06-14T20:00:00Z"); // 15 June 01:30 in Kolkata, 14 June in UTC
    expect(ageOn("2008-06-15", lateUtc, "Asia/Kolkata")).toBe(18);
    expect(ageOn("2008-06-15", lateUtc, "UTC")).toBe(17);
  });
  it("falls back to Asia/Kolkata for an invalid timezone", () => {
    const lateUtc = new Date("2026-06-14T20:00:00Z");
    expect(ageOn("2008-06-15", lateUtc, "Not/AZone")).toBe(18);
  });
  it("returns null for future dates and ages outside 5..100", () => {
    expect(ageOn("2027-01-01", NOW)).toBeNull();
    expect(ageOn("2023-01-01", NOW)).toBeNull(); // age 3
    expect(ageOn("2021-06-16", NOW)).toBeNull(); // age 4
    expect(ageOn("2021-06-15", NOW)).toBe(5);
    expect(ageOn("1920-01-01", NOW)).toBeNull(); // 106
    expect(ageOn("1926-06-15", NOW)).toBe(100);
    expect(ageOn(null, NOW)).toBeNull();
  });
});

describe("decideSharing", () => {
  const base = { now: NOW, tz: "Asia/Kolkata" };
  it("minor is always shared, with the setting off or on", () => {
    expect(decideSharing({ ...base, dob: "2010-01-01", shareAdultMovements: false })).toEqual({ share: true, basis: "MINOR" });
    expect(decideSharing({ ...base, dob: "2010-01-01", shareAdultMovements: true })).toEqual({ share: true, basis: "MINOR" });
  });
  it("adult follows the setting", () => {
    expect(decideSharing({ ...base, dob: "2000-01-01", shareAdultMovements: false })).toEqual({ share: false, basis: "ADULT_SETTING_OFF" });
    expect(decideSharing({ ...base, dob: "2000-01-01", shareAdultMovements: true })).toEqual({ share: true, basis: "ADULT_SETTING_ON" });
  });
  it("missing or unreadable DOB behaves as an adult", () => {
    for (const dob of [null, "", "garbage", "2008-02-30", "2099-01-01"]) {
      expect(decideSharing({ ...base, dob, shareAdultMovements: false })).toEqual({ share: false, basis: "UNKNOWN_SETTING_OFF" });
      expect(decideSharing({ ...base, dob, shareAdultMovements: true })).toEqual({ share: true, basis: "UNKNOWN_SETTING_ON" });
    }
  });
  it("turning 18 flips the rule on the birthday", () => {
    expect(decideSharing({ ...base, dob: "2008-06-16", shareAdultMovements: false }).share).toBe(true);
    expect(decideSharing({ ...base, dob: "2008-06-15", shareAdultMovements: false }).share).toBe(false);
  });
});

describe("guardianFirstName", () => {
  it("takes the first token, trims to 30 chars, defaults when empty", () => {
    expect(guardianFirstName("Aarav Kumar Singh")).toBe("Aarav");
    expect(guardianFirstName("  Aarav  ")).toBe("Aarav");
    expect(guardianFirstName("A".repeat(40))).toBe("A".repeat(30));
    expect(guardianFirstName("")).toBe("Your child");
    expect(guardianFirstName(null)).toBe("Your child");
  });
});

describe("maskEmail", () => {
  it("masks the local part and keeps the domain", () => {
    expect(maskEmail("aarav.k@gmail.com")).toBe("a***@gmail.com");
    expect(maskEmail("a@x.com")).toBe("a***@x.com");
    expect(maskEmail("no-at-sign")).toBe("***");
    expect(maskEmail("a@b@c")).toBe("***");
    expect(maskEmail("@x.com")).toBe("***");
  });
});
