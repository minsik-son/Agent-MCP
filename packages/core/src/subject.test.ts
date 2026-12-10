import { describe, expect, it } from "vitest";
import { toAgentTool } from "./agent-view.ts";
import type { OperationBinding } from "./openapi.ts";
import { buildUpstreamRequest } from "./request.ts";
import { subjectParamCandidates } from "./subject.ts";

const binding: OperationBinding = {
  params: [
    { arg: "userId", name: "userId", in: "path", required: true },
    { arg: "status", name: "status", in: "query", required: false },
  ],
};
const tool = {
  name: "listUserOrders",
  description: "List a user's orders",
  method: "GET",
  path: "/users/{userId}/orders",
  inputSchema: {
    type: "object",
    properties: { userId: { type: "string" }, status: { type: "string" } },
    required: ["userId"],
    additionalProperties: false,
  },
  access: "read" as const,
  binding,
  boundParams: [{ arg: "userId", bound: "subject" as const }],
};

describe("subject-bound parameters (ADR-14)", () => {
  it("suggests id-like parameters", () => {
    expect(subjectParamCandidates(binding).map((p) => p.name)).toEqual(["userId"]);
  });

  it("hides bound arguments from the agent", () => {
    const view = toAgentTool(tool);
    expect(view.inputSchema.properties).toEqual({ status: { type: "string" } });
    expect(view.inputSchema.required).toBeUndefined();
    // Without bindings the schema is unchanged.
    expect(toAgentTool({ ...tool, boundParams: [] }).inputSchema.required).toEqual(["userId"]);
  });

  it("fills them with the subject whatever the agent sends", () => {
    const req = buildUpstreamRequest("https://api.example/v1", tool, { userId: "someone-else", status: "open" }, { subject: "cust 42" });
    expect(req.url).toBe("https://api.example/v1/users/cust%2042/orders?status=open");
    expect(buildUpstreamRequest("https://api.example/v1", tool, {}, { subject: "c1" }).url).toBe("https://api.example/v1/users/c1/orders");
  });

  it("refuses to call without a subject", () => {
    expect(() => buildUpstreamRequest("https://api.example/v1", tool, {})).toThrow("signed-in user");
  });

  it("ignores bindings for arguments the operation no longer has", () => {
    const req = buildUpstreamRequest("https://api.example/v1", { ...tool, boundParams: [{ arg: "gone", bound: "subject" }] }, { userId: "u1" });
    expect(req.url).toBe("https://api.example/v1/users/u1/orders");
  });
});
