import { describe, it, expect } from "vitest";
import { generateAdminPassword } from "../providers/azure-password";

describe("generateAdminPassword", () => {
  it("meets Azure's length and complexity rules", () => {
    const pw = generateAdminPassword();
    expect(pw.length).toBeGreaterThanOrEqual(12);
    expect(pw.length).toBeLessThanOrEqual(72);
    for (const re of [/[A-Z]/, /[a-z]/, /[0-9]/, /[^A-Za-z0-9]/]) expect(pw).toMatch(re);
  });

  it("is different every time", () => {
    expect(new Set(Array.from({ length: 100 }, generateAdminPassword)).size).toBe(100);
  });
});
