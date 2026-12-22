import { describe, expect, it } from "vitest";
import {
  applySystemUpdate,
  BUCKET_COUNT,
  bucketStart,
  filterSystems,
  formatAge,
  formatAvailability,
  isStale,
  removeSystem,
  STATUS_ORDER,
  sortSystems,
  sparklinePath,
} from "../../src/web/lib/dashboard.ts";
import type { SystemStatus, SystemSummary } from "../../src/web/lib/types.ts";

const NOW = Date.parse("2026-12-22T10:10:00.000Z");

function system(overrides: Partial<SystemSummary> & { id: string }): SystemSummary {
  return {
    name: overrides.id,
    environment: "PROD",
    healthUrl: "http://x.test/health",
    readyUrl: null,
    intervalSeconds: 30,
    timeoutMs: 5000,
    allowSelfSigned: false,
    authHeaderName: null,
    hasAuthHeader: false,
    isPaused: false,
    status: "UP",
    consecutiveFailures: 0,
    lastCheckedAt: null,
    lastVersion: null,
    lastCommit: null,
    lastErrorCode: null,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("sortSystems", () => {
  it("orders DOWN, DEGRADED, UNKNOWN, UP, PAUSED", () => {
    const statuses: SystemStatus[] = ["UP", "PAUSED", "UNKNOWN", "DOWN", "DEGRADED"];
    const sorted = sortSystems(statuses.map((status) => system({ id: status, status })));
    expect(sorted.map((s) => s.status)).toEqual(["DOWN", "DEGRADED", "UNKNOWN", "UP", "PAUSED"]);
    expect(STATUS_ORDER).toEqual(["DOWN", "DEGRADED", "UNKNOWN", "UP", "PAUSED"]);
  });

  it("orders systems with the same status by name, Spanish order, without mutating", () => {
    const list = [
      system({ id: "1", name: "Ñandú" }),
      system({ id: "2", name: "zeta" }),
      system({ id: "3", name: "Árbol" }),
      system({ id: "4", name: "nube" }),
      system({ id: "5", name: "Caja", status: "DOWN" }),
    ];
    expect(sortSystems(list).map((s) => s.name)).toEqual([
      "Caja",
      "Árbol",
      "nube",
      "Ñandú",
      "zeta",
    ]);
    expect(list[0]?.name).toBe("Ñandú");
  });
});

describe("filterSystems", () => {
  const list = [
    system({ id: "a", environment: "PROD", status: "UP" }),
    system({ id: "b", environment: "QA", status: "DOWN" }),
    system({ id: "c", environment: "PROD", status: "DOWN" }),
  ];

  it("does not filter with all", () => {
    expect(filterSystems(list, { environment: "all", status: "all" })).toHaveLength(3);
  });

  it("keeps only matching environment, status or both", () => {
    expect(filterSystems(list, { environment: "PROD", status: "all" }).map((s) => s.id)).toEqual([
      "a",
      "c",
    ]);
    expect(filterSystems(list, { environment: "all", status: "DOWN" }).map((s) => s.id)).toEqual([
      "b",
      "c",
    ]);
    expect(filterSystems(list, { environment: "QA", status: "DOWN" }).map((s) => s.id)).toEqual([
      "b",
    ]);
    expect(filterSystems(list, { environment: "DEV", status: "all" })).toEqual([]);
  });
});

describe("applySystemUpdate and removeSystem", () => {
  const list = [system({ id: "a" }), system({ id: "b" })];

  it("replaces an existing id in place without duplicating it", () => {
    const updated = applySystemUpdate(list, system({ id: "a", status: "DOWN" }));
    expect(updated.map((s) => [s.id, s.status])).toEqual([
      ["a", "DOWN"],
      ["b", "UP"],
    ]);
    expect(list[0]?.status).toBe("UP");
  });

  it("appends a new id", () => {
    expect(applySystemUpdate(list, system({ id: "c" })).map((s) => s.id)).toEqual(["a", "b", "c"]);
  });

  it("removes the given id and ignores an unknown one", () => {
    expect(removeSystem(list, "a").map((s) => s.id)).toEqual(["b"]);
    expect(removeSystem(list, "zz")).toEqual(list);
  });
});

describe("isStale", () => {
  const ago = (ms: number) => new Date(NOW - ms).toISOString();

  it("is true for a check older than 90 s or none at all", () => {
    expect(isStale(ago(91_000), NOW)).toBe(true);
    expect(isStale(null, NOW)).toBe(true);
  });

  it("is false for a check 30 s old, or exactly 90 s old", () => {
    expect(isStale(ago(30_000), NOW)).toBe(false);
    expect(isStale(ago(90_000), NOW)).toBe(false);
  });

  it("is never true for a paused system", () => {
    expect(isStale(null, NOW, true)).toBe(false);
    expect(isStale(ago(3_600_000), NOW, true)).toBe(false);
  });
});

describe("sparklinePath", () => {
  it("is empty with fewer than 2 points", () => {
    expect(sparklinePath([], 120, 28)).toBe("");
    expect(sparklinePath([42], 120, 28)).toBe("");
  });

  it("starts with M and spans the width, higher values drawn higher", () => {
    const d = sparklinePath([10, 30, 20], 120, 28);
    expect(d).toMatch(/^M/);
    expect(d).toBe("M0,27 L60,1 L120,14");
  });

  it("draws a flat series across the middle", () => {
    expect(sparklinePath([5, 5], 100, 20)).toBe("M0,10 L100,10");
  });
});

describe("24 h bar and labels", () => {
  it("aligns the newest bucket with the current half hour and the oldest 23.5 h before", () => {
    expect(bucketStart(BUCKET_COUNT - 1, NOW).toISOString()).toBe("2026-12-22T10:00:00.000Z");
    expect(bucketStart(0, NOW).toISOString()).toBe("2026-12-21T10:30:00.000Z");
  });

  it("formats ages and availability", () => {
    expect(formatAge(null, NOW)).toBe("sin chequeos");
    expect(formatAge(new Date(NOW - 12_000).toISOString(), NOW)).toBe("hace 12 s");
    expect(formatAge(new Date(NOW - 3 * 60_000).toISOString(), NOW)).toBe("hace 3 min");
    expect(formatAge(new Date(NOW - 2 * 3_600_000).toISOString(), NOW)).toBe("hace 2 h");
    expect(formatAvailability(null)).toBe("—");
    expect(formatAvailability(66.7)).toBe("66,7 %");
    expect(formatAvailability(100)).toBe("100,0 %");
  });
});
