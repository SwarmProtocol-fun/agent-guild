// @vitest-environment node
import { describe, expect, it } from "vitest";
import { isPrivateAddress } from "@/lib/vault/egress";
import { isPrivateHostname } from "@/lib/url-validation";

describe("private address detection", () => {
  it.each(["127.0.0.1", "10.1.2.3", "169.254.169.254", "::1", "::ffff:127.0.0.1", "::ffff:7f00:1", "64:ff9b::7f00:1", "2002:7f00:1::", "fd00::1", "fe80::1"])(
    "%s is private", (ip) => expect(isPrivateAddress(ip)).toBe(true));
  it.each(["8.8.8.8", "2606:4700:4700::1111", "::ffff:8.8.8.8"])("%s is public", (ip) => expect(isPrivateAddress(ip)).toBe(false));
  it.each(["localhost", "localhost.", "[::1]", "[::ffff:7f00:1]", "metadata.google.internal"])(
    "host %s is private", (h) => expect(isPrivateHostname(h)).toBe(true));
  it("a normal host is not", () => expect(isPrivateHostname("example.com")).toBe(false));
});
