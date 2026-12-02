import { describe, expect, it } from "vitest";
import { isHumanName, isPersonAccount, looksLikeSymbol, personLabel, profileOwner } from "../deploy/dev-site/landing/admin/accounts.js";

describe("admin user list", () => {
  it("keeps real accounts", () => {
    expect(isPersonAccount("mohammad@forgechart.ir")).toBe(true);
    expect(isPersonAccount("ali.reza")).toBe(true);
    expect(isPersonAccount("owner")).toBe(true);
  });

  it("drops chart symbols that were listed as users", () => {
    expect(isPersonAccount("XAUUSD")).toBe(false);
    expect(isPersonAccount("FOREXCOM:XAUUSD")).toBe(false);
    expect(isPersonAccount("EURUSD")).toBe(false);
    expect(isPersonAccount("BTCUSDT")).toBe(false);
    expect(looksLikeSymbol("XAUUSD")).toBe(true);
  });

  it("keeps each profile's layers with that person", () => {
    expect(isHumanName("Layout")).toBe(false);
    expect(isHumanName("XAUUSD")).toBe(false);
    expect(profileOwner({ username: "", lastSymbol: "XAUUSD", charts: [{ name: "taha" }] })).toEqual({
      key: "name:taha",
      label: "taha",
      registered: false,
    });
    expect(profileOwner({ username: "", charts: [{ name: "Radiar" }, { name: "Layout" }] })?.key).toBe("name:radiar");
    expect(profileOwner({ username: "", lastSymbol: "XAUUSD", charts: [] })).toBeNull();
    expect(profileOwner({ username: "ada@forgechart.ir", charts: [{ name: "XAUUSD" }] })?.key).toBe("ada@forgechart.ir");
  });

  it("does not use a symbol as the person's name", () => {
    expect(personLabel("ada@forgechart.ir", "XAUUSD")).toBe("ada");
    expect(personLabel("ada@forgechart.ir", "Ada")).toBe("Ada");
    expect(personLabel("xauusd@forgechart.ir", "XAUUSD")).toBe("xauusd");
  });
});
