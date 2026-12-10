"use server";

import { generateTools, parseSpec, SpecError, MAX_SPEC_BYTES } from "@agent-gate/core";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireUser } from "@/lib/auth";

export type UploadState =
  | { error: string }
  | { ok: true; total: number; added: number; removed: number; warnings: string[] }
  | undefined;

/**
 * Parses an uploaded OpenAPI spec, stores it as a new version and syncs the
 * project's tools: new operations are added switched off, removed operations
 * are deleted, and existing tools keep their on/off setting.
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

  // RLS limits this to projects the user owns.
  const { data: project } = await supabase
    .from("projects")
    .select("id, upstream_base_url")
    .eq("id", projectId)
    .maybeSingle();
  if (!project) return { error: "Project not found." };

  const { data: latest } = await supabase
    .from("api_specs")
    .select("version")
    .eq("project_id", projectId)
    .order("version", { ascending: false })
    .limit(1)
    .maybeSingle();

  const { data: specRow, error: specError } = await supabase
    .from("api_specs")
    .insert({
      project_id: projectId,
      version: (latest?.version ?? 0) + 1,
      source_format: spec.format,
      source,
      title: spec.title,
      spec_version: spec.specVersion,
      warnings,
    })
    .select("id")
    .single();
  if (specError) return { error: `Could not save the spec: ${specError.message}` };

  const { data: existing } = await supabase.from("tools").select("name, enabled").eq("project_id", projectId);
  const wasEnabled = new Map((existing ?? []).map((t) => [t.name as string, t.enabled as boolean]));
  const newNames = new Set(tools.map((t) => t.name));

  const { error: upsertError } = await supabase.from("tools").upsert(
    tools.map((t) => ({
      project_id: projectId,
      spec_id: specRow.id,
      name: t.name,
      description: t.description,
      method: t.method,
      path: t.path,
      input_schema: t.inputSchema,
      binding: t.binding,
      access: t.access,
      enabled: wasEnabled.get(t.name) ?? false,
    })),
    { onConflict: "project_id,name" },
  );
  if (upsertError) return { error: `Could not save the tools: ${upsertError.message}` };

  const removedNames = [...wasEnabled.keys()].filter((n) => !newNames.has(n));
  if (removedNames.length) {
    await supabase.from("tools").delete().eq("project_id", projectId).in("name", removedNames);
  }

  if (!project.upstream_base_url && spec.serverUrl) {
    await supabase.from("projects").update({ upstream_base_url: spec.serverUrl }).eq("id", projectId);
  }

  revalidatePath(`/dashboard/projects/${projectId}`);
  return {
    ok: true,
    total: tools.length,
    added: tools.filter((t) => !wasEnabled.has(t.name)).length,
    removed: removedNames.length,
    warnings,
  };
}

export async function setToolEnabled(projectId: string, toolId: string, enabled: boolean) {
  const { supabase } = await requireUser();
  await supabase.from("tools").update({ enabled }).eq("id", toolId).eq("project_id", projectId);
  revalidatePath(`/dashboard/projects/${projectId}`);
}

/** Switches on every read-only tool: a safe starting point for most businesses. */
export async function enableReadTools(projectId: string) {
  const { supabase } = await requireUser();
  await supabase.from("tools").update({ enabled: true }).eq("project_id", projectId).eq("access", "read");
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
