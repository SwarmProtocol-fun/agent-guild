import { randomBytes } from "node:crypto";

/**
 * Random admin password for a new Azure VM (256 bits of entropy).
 * The fixed prefix guarantees Azure's complexity rule (upper, lower, digit,
 * symbol); total length is 47, inside Azure's 12-72 limit for Linux.
 */
export function generateAdminPassword(): string {
  return `Aa1!${randomBytes(32).toString("base64url")}`;
}
