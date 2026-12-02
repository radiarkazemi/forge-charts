import { describe, expect, it } from "vitest";
import { isPersonAccount, looksLikeSymbol, personLabel } from "../deploy/dev-site/landing/admin/accounts.js";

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

  it("does not use a symbol as the person's name", () => {
    expect(personLabel("ada@forgechart.ir", "XAUUSD")).toBe("ada");
    expect(personLabel("ada@forgechart.ir", "Ada")).toBe("Ada");
    expect(personLabel("xauusd@forgechart.ir", "XAUUSD")).toBe("xauusd");
  });
});
