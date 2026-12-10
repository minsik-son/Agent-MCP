import { afterEach, describe, expect, it, vi } from "vitest";
import { AuditQueue, safeToolName, type AuditRecord } from "./audit.ts";

const row = (i: number): AuditRecord => ({
  createdAt: new Date().toISOString(),
  projectId: "p",
  consentId: null,
  endUserId: null,
  clientId: null,
  toolId: null,
  toolName: `t${i}`,
  access: "read",
  status: "ok",
  reason: null,
  httpStatus: 200,
  latencyMs: 1,
  upstreamMs: 1,
  responseBytes: 1,
  maskedCounts: {},
  requestId: `r${i}`,
});

afterEach(() => vi.useRealTimers());

describe("AuditQueue (ADR-13)", () => {
  it("writes after one second, or at once when 100 rows are waiting", async () => {
    vi.useFakeTimers();
    const batches: AuditRecord[][] = [];
    const q = new AuditQueue({ sink: { insertAudit: async (rows) => void batches.push(rows) } });
    q.push(row(1));
    expect(batches).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1000);
    expect(batches.map((b) => b.length)).toEqual([1]);

    for (let i = 0; i < 100; i++) q.push(row(i));
    await vi.advanceTimersByTimeAsync(0);
    expect(batches.map((b) => b.length)).toEqual([1, 100]);
  });

  it("keeps rows and retries when the database fails", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "error").mockImplementation(() => {});
    let fail = true;
    const written: AuditRecord[] = [];
    const q = new AuditQueue({
      sink: {
        insertAudit: async (rows) => {
          if (fail) throw Object.assign(new Error("down"), { code: "PGRST000" });
          written.push(...rows);
        },
      },
    });
    q.push(row(1));
    q.push(row(2));
    await vi.advanceTimersByTimeAsync(1000);
    expect(q.size).toBe(2);
    fail = false;
    await vi.advanceTimersByTimeAsync(2000);
    expect(written.map((r) => r.requestId)).toEqual(["r1", "r2"]);
    expect(q.size).toBe(0);
  });

  it("reports full at the limit", () => {
    const q = new AuditQueue({ sink: { insertAudit: () => new Promise(() => {}) }, maxQueue: 3, batchSize: 100 });
    q.push(row(1));
    q.push(row(2));
    expect(q.full).toBe(false);
    q.push(row(3));
    expect(q.full).toBe(true);
  });

  it("keeps agent-supplied tool names only when they are plain identifiers", () => {
    expect(safeToolName("list_orders")).toBe("list_orders");
    expect(safeToolName("send jane@example.com")).toBe("(invalid name)");
  });
});
