"use server";

import type { BoundParam, OperationBinding } from "@agent-gate/core";
import { generateTools, parseSpec, SpecError, MAX_SPEC_BYTES } from "@agent-gate/core";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireUser } from "@/lib/auth";
import { callAuthInternal } from "@/lib/auth-internal";

export type UploadState =
  | { error: string }
  | {
      ok: true;
      total: number;
      added: number;
      removed: number;
      /** Tools switched off because their method, path or parameters changed (B-07). */
      needsReview: number;
      warnings: string[];
    }
  | undefined;

const applySpecResult = z.object({
  total: z.number(),
  added: z.number(),
  removed: z.number(),
  needs_review: z.number(),
});

/**
 * Parses an uploaded OpenAPI spec and applies it in one database transaction
 * (`apply_spec`, B-16): a new spec version is stored, new operations are added
 * switched off, removed operations are deleted, and a tool whose operation
 * changed is switched off until someone reviews it (B-07).
 */
export async function uploadSpec(projectId: string, _prev: UploadState, formData: FormData): Promise<UploadState> {
  const file = formData.get("file");
  let source = String(formData.get("source") ?? "");
  if (file instanceof File && file.size > 0) {
    if (file.size > MAX_SPEC_BYTES) return { error: "The spec is larger than 2 MB." };
    source = await file.text();
  }

  let spec: ReturnType<typeof parseSpec>;
  let generated: ReturnType<typeof generateTools>;
  try {
    spec = parseSpec(source);
    generated = generateTools(spec.doc);
  } catch (e) {
    return { error: e instanceof SpecError ? e.message : "Could not read the spec." };
  }
  const { tools, warnings } = generated;
  if (tools.length === 0) return { error: "No API operations were found in this spec." };

  const { supabase } = await requireUser();
  const { data, error } = await supabase.rpc("apply_spec", {
    p_project_id: projectId,
    p_spec: {
      source_format: spec.format,
      source,
      title: spec.title,
      spec_version: spec.specVersion,
      warnings,
      server_url: spec.serverUrl,
    },
    p_tools: tools.map((t) => ({
      operation_key: t.operationKey,
      name: t.name,
      description: t.description,
      method: t.method,
      path: t.path,
      input_schema: t.inputSchema,
      access: t.access,
      binding: t.binding,
    })),
  });
  if (error) {
    if (error.code === "42501") return { error: "Project not found." };
    console.error("[web] apply_spec failed", error.code, error.message);
    return { error: "Could not save the spec. Nothing was changed." };
  }
  const result = applySpecResult.parse(data);

  revalidatePath(`/dashboard/projects/${projectId}`);
  return {
    ok: true,
    total: result.total,
    added: result.added,
    removed: result.removed,
    needsReview: result.needs_review,
    warnings,
  };
}

/** Turning a tool on counts as reviewing it, which clears a needs-review flag. */
export async function setToolEnabled(projectId: string, toolId: string, enabled: boolean) {
  const { supabase } = await requireUser();
  await supabase
    .from("tools")
    .update(enabled ? { enabled, needs_review: false } : { enabled })
    .eq("id", toolId)
    .eq("project_id", projectId);
  revalidatePath(`/dashboard/projects/${projectId}`);
}

/**
 * Switches on every read-only tool: a safe starting point for most businesses.
 * Tools waiting for review stay off; they must be turned on one by one.
 */
export async function enableReadTools(projectId: string) {
  const { supabase } = await requireUser();
  await supabase
    .from("tools")
    .update({ enabled: true })
    .eq("project_id", projectId)
    .eq("access", "read")
    .eq("needs_review", false);
  revalidatePath(`/dashboard/projects/${projectId}`);
}

/**
 * Binds (or unbinds) a tool argument to the signed-in user's ID (ADR-14). The
 * gateway then hides it from agents and fills it with the user's ID.
 */
export async function setBoundParam(projectId: string, toolId: string, arg: string, bind: boolean) {
  const { supabase } = await requireUser();
  const { data } = await supabase
    .from("tools")
    .select("binding, bound_params")
    .eq("id", toolId)
    .eq("project_id", projectId)
    .maybeSingle();
  if (!data) return;
  const binding = data.binding as OperationBinding;
  // Only path, query and header parameters can be bound (not body fields).
  if (!binding.params.some((p) => p.arg === arg)) return;
  const current = ((data.bound_params ?? []) as BoundParam[]).filter((b) => b.arg !== arg);
  const next: BoundParam[] = bind ? [...current, { arg, bound: "subject" }] : current;
  await supabase.from("tools").update({ bound_params: next }).eq("id", toolId).eq("project_id", projectId);
  revalidatePath(`/dashboard/projects/${projectId}`);
}

export type SettingsState = { error?: string; saved?: boolean } | undefined;

const baseUrlSchema = z.union([z.literal(""), z.url({ protocol: /^https?$/, error: "Enter an http(s) URL." })]);

export async function updateBaseUrl(projectId: string, _prev: SettingsState, formData: FormData): Promise<SettingsState> {
  const parsed = baseUrlSchema.safeParse(String(formData.get("upstream_base_url") ?? "").trim());
  if (!parsed.success) return { error: parsed.error.issues[0]?.message };
  const { supabase } = await requireUser();
  const { error } = await supabase
    .from("projects")
    .update({ upstream_base_url: parsed.data || null })
    .eq("id", projectId);
  if (error) return { error: error.message };
  revalidatePath(`/dashboard/projects/${projectId}`);
  return { saved: true };
}

export type SignInState = { error?: string; saved?: boolean } | undefined;

/** Saves how this project's end users sign in (signed handoff, ADR-1). */
export async function saveSignIn(projectId: string, _prev: SignInState, formData: FormData): Promise<SignInState> {
  await requireUser();
  const alg = String(formData.get("handoff_alg") ?? "HS256");
  const jwksUrl = String(formData.get("handoff_jwks_url") ?? "").trim();
  const res = await callAuthInternal(`projects/${projectId}/identity-connector`, {
    method: "PUT",
    body: {
      kind: "signed_handoff",
      connect_url: String(formData.get("connect_url") ?? "").trim(),
      handoff_alg: alg,
      ...(alg === "ES256" && jwksUrl ? { handoff_jwks_url: jwksUrl } : {}),
    },
  });
  if (!res.ok) {
    if (res.status === 400) return { error: String(res.data?.message ?? "Check the URLs and try again.") };
    return { error: "Could not save. Try again in a moment." };
  }
  revalidatePath(`/dashboard/projects/${projectId}`);
  return { saved: true };
}

/** Connects a hosted sign-in provider (OIDC). The client secret goes straight to apps/auth, which encrypts it. */
export async function saveOidcSignIn(projectId: string, _prev: SignInState, formData: FormData): Promise<SignInState> {
  await requireUser();
  const secret = String(formData.get("oidc_client_secret") ?? "").trim();
  const res = await callAuthInternal(`projects/${projectId}/identity-connector`, {
    method: "PUT",
    body: {
      kind: "oidc",
      oidc_issuer: String(formData.get("oidc_issuer") ?? "").trim(),
      oidc_client_id: String(formData.get("oidc_client_id") ?? "").trim(),
      ...(secret ? { oidc_client_secret: secret } : {}),
    },
  });
  if (!res.ok) {
    if (res.status === 400) return { error: String(res.data?.message ?? "Check the settings and try again.") };
    return { error: "Could not save. Try again in a moment." };
  }
  revalidatePath(`/dashboard/projects/${projectId}`);
  return { saved: true };
}

/** ADR-2: how the assertion is sent, plus an optional static header. The header value goes straight to apps/auth, which encrypts it. */
export async function saveUpstreamAuth(projectId: string, _prev: SignInState, formData: FormData): Promise<SignInState> {
  await requireUser();
  const mode = String(formData.get("mode") ?? "assertion_bearer");
  const name = String(formData.get("header_name") ?? "").trim();
  const value = String(formData.get("header_value") ?? "");
  const body =
    mode === "assertion_header"
      ? {
          mode,
          ...(name ? { header_name: name } : {}),
          ...(value ? { header_value: value } : {}),
          ...(formData.get("remove_header") ? { remove_header: true } : {}),
        }
      : { mode: "assertion_bearer" };
  const res = await callAuthInternal(`projects/${projectId}/upstream-auth`, { method: "PUT", body });
  if (!res.ok) {
    if (res.status === 400) return { error: String(res.data?.message ?? "Check the header and try again.") };
    return { error: "Could not save. Try again in a moment." };
  }
  revalidatePath(`/dashboard/projects/${projectId}`);
  return { saved: true };
}

export type SecretState = { error?: string; secret?: string } | undefined;

/** Creates a new handoff signing secret. The value is returned once and never shown again. */
export async function createHandoffSecret(projectId: string): Promise<SecretState> {
  await requireUser();
  const res = await callAuthInternal(`projects/${projectId}/handoff-secret`, { method: "POST" });
  if (!res.ok || typeof res.data?.secret !== "string") return { error: "Could not create a secret. Try again in a moment." };
  revalidatePath(`/dashboard/projects/${projectId}`);
  return { secret: res.data.secret };
}
