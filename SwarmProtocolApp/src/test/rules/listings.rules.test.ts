// @vitest-environment node
/** firestore.rules for marketplace listings and third-party mods. Needs the emulator (npm run test:rules). */
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, it } from "vitest";
import { assertFails, assertSucceeds, initializeTestEnvironment, type RulesTestEnvironment } from "@firebase/rules-unit-testing";
import { addDoc, collection, deleteDoc, doc, getDoc, setDoc, updateDoc, type Firestore } from "firebase/firestore";

const emulator = process.env.FIRESTORE_EMULATOR_HOST;

describe.skipIf(!emulator)("firestore.rules — listings", () => {
  let env: RulesTestEnvironment;
  let alice: Firestore;
  let bob: Firestore;
  const kinds = [["communityMarketItems", "submittedBy"], ["marketplaceAgents", "authorWallet"]] as const;

  beforeAll(async () => {
    const [host, port] = emulator!.split(":");
    env = await initializeTestEnvironment({
      projectId: "demo-agent-guild-listing-rules",
      firestore: { rules: readFileSync(path.resolve(__dirname, "../../../../firestore.rules"), "utf8"), host, port: Number(port) },
    });
    await env.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      for (const [name, owner] of kinds) await setDoc(doc(db, `${name}/l1`), { [owner]: "alice", status: "pending" });
      await setDoc(doc(db, "organizations/org1"), { ownerAddress: "alice", members: ["alice"] });
      await setDoc(doc(db, "remoteModInstalls/org1__x-a"), { orgId: "org1" });
    });
    alice = env.authenticatedContext("alice").firestore() as unknown as Firestore;
    bob = env.authenticatedContext("bob").firestore() as unknown as Firestore;
  });
  afterAll(async () => { await env?.cleanup(); });

  it.each(kinds)("%s: a publisher can't approve or create their own listing", async (name, owner) => {
    await assertFails(updateDoc(doc(alice, `${name}/l1`), { status: "approved" }));
    await assertFails(addDoc(collection(alice, name), { [owner]: "alice", status: "approved" }));
  });
  it.each(kinds)("%s: readable by all, deletable by the publisher only", async (name) => {
    await assertSucceeds(getDoc(doc(bob, `${name}/l1`)));
    await assertFails(deleteDoc(doc(bob, `${name}/l1`)));
    await assertSucceeds(deleteDoc(doc(alice, `${name}/l1`)));
  });
  it("third-party mod records are closed to browsers, org owners included", async () => {
    await assertFails(getDoc(doc(alice, "remoteModInstalls/org1__x-a")));
    await assertFails(setDoc(doc(alice, "remoteModInstalls/org1__x-b"), { orgId: "org1", enabled: true }));
    await assertFails(setDoc(doc(alice, "remoteMods/x-a"), { status: "active" }));
  });
});
