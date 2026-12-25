#!/usr/bin/env node
/**
 * One-time backfill: give orgs that already use a bundled mod the Market
 * install the dispatcher now requires (src/lib/mods/install-gate.ts).
 * Without it, an org that never pressed "Get" loses the mod on deploy.
 *
 * Usage is read from the data each mod stores. An org with any install record,
 * even a switched-off one, is left alone. Safe to run twice, and while live.
 * Run it BEFORE deploying the gate. Dry run by default; pass --apply to write.
 *
 *   node --env-file=.env.local scripts/backfill-mod-installs.mjs
 *   node --env-file=.env.local scripts/backfill-mod-installs.mjs --apply
 *
 * Can't detect: tagem-wallet and crypto-wallet (store nothing), people who only looked at a
 * mod, or an org that uninstalled a mod but still has data (it's reinstalled,
 * so check the dry run). Anyone missed can install from the Market.
 *
 * Needs NEXT_PUBLIC_FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, FIREBASE_PRIVATE_KEY
 * — or FIRESTORE_EMULATOR_HOST to run against the emulator.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Collections that only have documents for orgs or agents using the mod. */
export const USAGE = {
  "dimos-bench": ["dimosBenchRuns", "dimosBenchJobs", "dimosBenchWorkers", "dimosBenchEpisodes"],
  ethereum: ["ethPaperWallets", "ethPaperTrades", "ethAgentPolicies", "ethModActivity", "ethStandingOrders", "ethWatches", "ethPaymentRequests", "ethAlerts"],
  "hyperliquid-trading": ["hyperliquidPaperAccounts", "hyperliquidWallets", "hyperliquidTrades", "hyperliquidStrategies", "hyperliquidRiskConfig"],
  opengym: ["gymWorkouts", "gymBodyweight", "gymLinks"],
  "polymarket-trading": ["polymarketAccounts", "polymarketTrades", "polymarketBots"],
  "robinhood-trading": ["robinhoodConnections", "robinhoodOrders", "robinhoodActivity"],
  "solana-settlement": ["solanaPaperWallets", "solanaPaperTrades", "solanaAgentPolicies", "solanaModActivity", "solanaStandingOrders", "solanaWatches", "solanaPaymentRequests", "solanaAlerts", "solanaSettlements"],
  "tempo-settlement": ["tempoPayouts"],
};

/**
 * Which installs are missing. Pure.
 * usage: [{ modId, orgId?, agentId? }]; agentOrgs: agentId → orgId;
 * orgIds: orgs that exist; installed: "orgId|modId" for every install record.
 */
export function planBackfill({ usage, agentOrgs, orgIds, installed }) {
  const missing = new Map();
  for (const { modId, orgId, agentId } of usage) {
    const org = orgId || agentOrgs.get(agentId);
    const key = `${org}|${modId}`;
    if (org && orgIds.has(org) && !installed.has(key)) missing.set(key, { orgId: org, modId });
  }
  return [...missing.values()].sort((a, b) => a.modId.localeCompare(b.modId) || a.orgId.localeCompare(b.orgId));
}

async function main() {
  const apply = process.argv.includes("--apply");
  const projectId = process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID || process.env.GCLOUD_PROJECT;
  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
  const privateKey = process.env.FIREBASE_PRIVATE_KEY?.replace(/\\n/g, "\n");
  const emulator = process.env.FIRESTORE_EMULATOR_HOST;
  if (!projectId || (!emulator && (!clientEmail || !privateKey))) {
    console.error("Missing NEXT_PUBLIC_FIREBASE_PROJECT_ID / FIREBASE_CLIENT_EMAIL / FIREBASE_PRIVATE_KEY (or FIRESTORE_EMULATOR_HOST)");
    process.exit(1);
  }
  const { initializeApp, cert } = await import("firebase-admin/app");
  const { getFirestore, FieldValue } = await import("firebase-admin/firestore");
  const db = getFirestore(emulator ? initializeApp({ projectId }) : initializeApp({ credential: cert({ projectId, clientEmail, privateKey }) }));
  console.log(`Project ${projectId}${emulator ? ` (emulator ${emulator})` : ""}${apply ? "" : " — dry run, pass --apply to write"}`);

  const read = async (name, ...fields) => (await db.collection(name).select(...fields).get()).docs.map((d) => ({ id: d.id, ...d.data() }));
  const [orgs, agents, inventory, installs, ...used] = await Promise.all([
    read("organizations", "ownerAddress"),
    read("agents", "orgId", "organizationId"),
    read("installedSkills", "orgId", "skillId"),
    read("modInstallations", "orgId", "modId"),
    ...Object.entries(USAGE).flatMap(([modId, names]) => names.map(async (name) => {
      const docs = await read(name, "orgId", "agentId");
      const lost = docs.filter((d) => !d.orgId && !d.agentId).length;
      if (lost) console.warn(`  ${name}: ${lost} document(s) name no org or agent — skipped`);
      return docs.map((d) => ({ modId, orgId: d.orgId, agentId: d.agentId }));
    })),
  ]);

  const plan = planBackfill({
    usage: used.flat(),
    agentOrgs: new Map(agents.map((a) => [a.id, a.orgId || a.organizationId])),
    orgIds: new Set(orgs.map((o) => o.id)),
    installed: new Set([
      ...inventory.map((i) => `${i.orgId}|${i.skillId}`),
      ...installs.map((i) => `${i.orgId}|${String(i.modId).replace(/^mod-/, "")}`),
    ]),
  });

  for (const { orgId, modId } of plan) {
    console.log(`  ${modId}: ${orgId}`);
    if (!apply) continue;
    // Same row the Market's "Get" button writes; the fixed id makes a rerun a no-op.
    await db.collection("installedSkills").doc(`backfill_${orgId}__${modId}`).set({
      orgId, skillId: modId, enabled: true, config: {}, installedBy: "usage-backfill", installedAt: FieldValue.serverTimestamp(),
    });
  }
  console.log(`${apply ? "Added" : "Would add"} ${plan.length} install(s).`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => { console.error(err); process.exit(1); });
}
