/**
 * Audit log writer (ADR-13). Tool calls push one record each into an in-memory
 * queue; it is written in batches every second or every 100 records. When the
 * queue holds 5,000 records the gateway refuses tool calls (503) rather than
 * run calls it cannot log.
 *
 * A record never holds values: no arguments, no response bodies, no API error
 * text. `reason` is a fixed code and `maskedCounts` holds counts by kind.
 */
import type { MaskCounts } from "@agent-gate/core";

export type AuditStatus = "ok" | "denied" | "error";

/** Fixed reason codes (the database also checks the format). */
export type AuditReason =
  | "tool_not_granted"
  | "unknown_tool"
  | "invalid_arguments"
  | "no_base_url"
  | "credentials_failed"
  | "upstream_http_error"
  | "upstream_unreachable"
  | "upstream_timeout"
  | "upstream_redirect"
  | "upstream_too_large"
  | "upstream_url_blocked"
  | "masking_failed"
  | "approval_required"
  | "approval_declined"
  | "approval_limit"
  | "rate_limited"
  | "internal_error";

export interface AuditRecord {
  createdAt: string;
  projectId: string;
  consentId: string | null;
  endUserId: string | null;
  clientId: string | null;
  toolId: string | null;
  toolName: string;
  access: "read" | "write" | null;
  status: AuditStatus;
  reason: AuditReason | null;
  httpStatus: number | null;
  latencyMs: number;
  upstreamMs: number | null;
  responseBytes: number | null;
  maskedCounts: MaskCounts;
  requestId: string;
}

export interface AuditSink {
  insertAudit(rows: AuditRecord[]): Promise<void>;
}

export interface AuditQueueOptions {
  sink: AuditSink;
  flushMs?: number;
  batchSize?: number;
  maxQueue?: number;
}

/** Tool names come from the agent for unknown tools: keep only safe identifiers. */
export function safeToolName(name: string): string {
  return /^[A-Za-z0-9_.:-]{1,128}$/.test(name) ? name : "(invalid name)";
}

export class AuditQueue {
  readonly maxQueue: number;
  private readonly sink: AuditSink;
  private readonly batchSize: number;
  private readonly flushMs: number;
  private queue: AuditRecord[] = [];
  private timer: NodeJS.Timeout | null = null;
  private flushing: Promise<void> | null = null;
  private failures = 0;

  constructor(opts: AuditQueueOptions) {
    this.sink = opts.sink;
    this.flushMs = opts.flushMs ?? 1000;
    this.batchSize = opts.batchSize ?? 100;
    this.maxQueue = opts.maxQueue ?? 5000;
  }

  get size(): number {
    return this.queue.length;
  }

  /** True when new tool calls must be refused (ADR-13). */
  get full(): boolean {
    return this.queue.length >= this.maxQueue;
  }

  push(record: AuditRecord) {
    this.queue.push(record);
    if (this.queue.length >= this.batchSize && this.failures === 0) void this.flush();
    else this.schedule();
  }

  private schedule() {
    if (this.timer || this.queue.length === 0) return;
    // Back off while the database is failing (up to 30 s), so a broken sink does not spin.
    const delay = Math.min(this.flushMs * 2 ** this.failures, 30_000);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush();
    }, delay);
    this.timer.unref();
  }

  /** Writes everything queued so far. Failed batches go back to the front of the queue. */
  flush(): Promise<void> {
    if (this.flushing) return this.flushing;
    this.flushing = (async () => {
      try {
        while (this.queue.length > 0) {
          const batch = this.queue.slice(0, this.batchSize);
          try {
            await this.sink.insertAudit(batch);
            this.queue.splice(0, batch.length);
            this.failures = 0;
          } catch (e) {
            this.failures = Math.min(this.failures + 1, 5);
            // Only the error code: a database error can quote the row.
            console.error("[gateway] audit write failed; will retry", {
              queued: this.queue.length,
              code: (e as { code?: string }).code ?? (e as Error).name,
            });
            break;
          }
        }
      } finally {
        this.flushing = null;
        if (this.timer) {
          clearTimeout(this.timer);
          this.timer = null;
        }
        this.schedule();
      }
    })();
    return this.flushing;
  }

  /** Flushes on shutdown. */
  async close() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    await this.flush();
  }
}
