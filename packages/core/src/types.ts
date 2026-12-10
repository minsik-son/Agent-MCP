/** Shared domain types used by both the console (web) and the gateway. */

export type DataRegion = "ca" | "us" | "kr";

export type ToolAccess = "read" | "write";

export type Sensitivity = "low" | "medium" | "high";

export type AuditStatus = "ok" | "denied" | "error";

/** A tool generated from one OpenAPI operation (filled in during week 2). */
export interface GatewayTool {
  id: string;
  projectId: string;
  name: string;
  description: string | null;
  method: string;
  path: string;
  inputSchema: Record<string, unknown>;
  access: ToolAccess;
  sensitivity: Sensitivity;
  enabled: boolean;
}
