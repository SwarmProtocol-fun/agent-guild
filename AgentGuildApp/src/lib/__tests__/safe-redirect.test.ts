import { describe, it, expect } from "vitest";
import { safeRedirectPath } from "../safe-redirect";

describe("safeRedirectPath", () => {
  it.each(["/lending", "/jobs/42?tab=bids#top", "/market?next=https://example.com"])("allows %s", (p) => {
    expect(safeRedirectPath(p)).toBe(p);
  });

  it.each([
    null, "", "https://evil.com", "//evil.com", "/\\evil.com", "/\t/evil.com", "/.//evil.com",
    "javascript:alert(1)", "evil.com",
  ])("falls back for %j", (p) => {
    expect(safeRedirectPath(p)).toBe("/dashboard");
  });
});
