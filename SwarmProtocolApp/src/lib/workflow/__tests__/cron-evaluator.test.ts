import { describe, it, expect, vi, beforeEach } from "vitest";

const docUpdate = vi.fn();
const jobs: Record<string, unknown>[] = [];

vi.mock("@/lib/firebase-admin", () => ({
  adminDb: () => ({
    collection: () => ({
      where: () => ({ get: async () => ({ docs: jobs.map((j) => ({ id: j.id, data: () => j })) }) }),
      doc: (id: string) => ({ update: (data: unknown) => docUpdate(id, data) }),
    }),
  }),
}));
vi.mock("@/lib/firestore-admin", () => ({
  ensureAgentGroupChat: async () => ({ id: "hub" }),
  sendMessage: vi.fn(async () => "msg"),
  getAgent: vi.fn(),
}));
vi.mock("@/lib/daily-summary", () => ({}));
vi.mock("@/lib/cron-history", () => ({ recordCronExecution: vi.fn() }));
vi.mock("@/lib/redis", () => ({ getRedis: () => null }));
vi.mock("../triggers", () => ({ fireEvent: vi.fn() }));

import { cronMatchesNow, evaluateRegularCronJobs } from "../cron-evaluator";

describe("cronMatchesNow with a time zone", () => {
  // 2026-10-07T13:00:00Z is 09:00 in New York (EDT) and 06:00 in Los Angeles (PDT)
  const instant = new Date("2026-10-07T13:00:00Z");

  it("reads fields in the given zone", () => {
    expect(cronMatchesNow("0 9 * * *", instant, "America/New_York")).toBe(true);
    expect(cronMatchesNow("0 9 * * *", instant, "America/Los_Angeles")).toBe(false);
    expect(cronMatchesNow("0 6 * * *", instant, "America/Los_Angeles")).toBe(true);
    expect(cronMatchesNow("0 13 * * *", instant, "UTC")).toBe(true);
  });

  it("uses the zone's weekday and day of month across midnight", () => {
    // 2026-10-05T02:30Z is Sunday Oct 4, 19:30 in Los Angeles
    const lateSunday = new Date("2026-10-05T02:30:00Z");
    expect(cronMatchesNow("30 19 * * 0", lateSunday, "America/Los_Angeles")).toBe(true);
    expect(cronMatchesNow("30 19 4 10 *", lateSunday, "America/Los_Angeles")).toBe(true);
    expect(cronMatchesNow("30 2 * * 1", lateSunday, "UTC")).toBe(true);
  });

  it("treats midnight as hour 0", () => {
    expect(cronMatchesNow("0 0 * * *", new Date("2026-10-07T00:00:00Z"), "UTC")).toBe(true);
  });

  it("falls back to UTC for an invalid zone", () => {
    expect(cronMatchesNow("0 13 * * *", instant, "Not/AZone")).toBe(true);
  });
});

describe("cronMatchesNow field syntax", () => {
  /** Minutes past 09:00 UTC on Sunday 2026-12-27 at which the expression fires. */
  const minutes = (expr: string) =>
    Array.from({ length: 60 }, (_, m) => m).filter((m) =>
      cronMatchesNow(expr, new Date(Date.UTC(2026, 11, 27, 9, m)), "UTC"));
  /** Days in the week of Sunday 2026-12-27 (0) to Saturday (6) on which it fires at 09:00 UTC. */
  const days = (expr: string) =>
    Array.from({ length: 7 }, (_, d) => d).filter((d) =>
      cronMatchesNow(expr, new Date(Date.UTC(2026, 11, 27 + d, 9, 0)), "UTC"));

  it("steps through a range instead of firing every minute of it", () => {
    expect(minutes("0-30/10 * * * *")).toEqual([0, 10, 20, 30]);
    expect(minutes("5-20/7 * * * *")).toEqual([5, 12, 19]);
  });

  it("steps from a start value to the end of the field", () => {
    expect(minutes("5/20 * * * *")).toEqual([5, 25, 45]);
  });

  it("honours every item of a list that contains a step", () => {
    expect(minutes("*/15,50 * * * *")).toEqual([0, 15, 30, 45, 50]);
    expect(minutes("50,*/15 * * * *")).toEqual([0, 15, 30, 45, 50]);
  });

  it("accepts 7 as Sunday, alone and as the end of a range", () => {
    expect(days("0 9 * * 7")).toEqual([0]);
    expect(days("0 9 * * 5-7")).toEqual([0, 5, 6]);
    expect(days("0 9 * * 0-7")).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });

  it("accepts weekday and month names in any case", () => {
    expect(days("0 9 * * MON-FRI")).toEqual([1, 2, 3, 4, 5]);
    expect(days("0 9 * dec sun")).toEqual([0]);
    expect(days("0 9 * nov *")).toEqual([]);
  });

  it("keeps plain values, ranges, lists and steps working", () => {
    expect(minutes("7 * * * *")).toEqual([7]);
    expect(minutes("07 * * * *")).toEqual([7]);
    expect(minutes("1-3,9 * * * *")).toEqual([1, 2, 3, 9]);
    expect(minutes("*/20 * * * *")).toEqual([0, 20, 40]);
    expect(days("0 9 * * 1-5")).toEqual([1, 2, 3, 4, 5]);
  });

  it("never fires on a malformed field", () => {
    for (const field of ["*/0", "*/x", "5-", "-5", "1-2-3", "10x", "*/5/2", "", "MON"]) {
      expect(minutes(`${field} * * * *`)).toEqual([]);
    }
  });
});

describe("evaluateRegularCronJobs", () => {
  beforeEach(() => {
    jobs.length = 0;
    docUpdate.mockReset();
  });

  it("writes lastRun on the job after it fires", async () => {
    jobs.push({ id: "j1", orgId: "o1", name: "Ping", message: "hi", schedule: "* * * * *", enabled: true, timezone: "UTC" });
    const res = await evaluateRegularCronJobs();
    expect(res.fired).toBe(1);
    expect(docUpdate).toHaveBeenCalledWith("j1", {
      lastRun: expect.objectContaining({ success: true, time: expect.any(Date), durationMs: expect.any(Number) }),
    });
  });

  it("skips jobs whose schedule doesn't match in their zone", async () => {
    const now = new Date();
    // An hour that is never "now" in UTC
    const otherHour = (now.getUTCHours() + 12) % 24;
    jobs.push({ id: "j2", orgId: "o1", name: "Later", message: "x", schedule: `* ${otherHour} * * *`, enabled: true, timezone: "UTC" });
    const res = await evaluateRegularCronJobs();
    expect(res.fired).toBe(0);
    expect(docUpdate).not.toHaveBeenCalled();
  });
});
