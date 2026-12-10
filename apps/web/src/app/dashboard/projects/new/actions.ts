"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { requireUser } from "@/lib/auth";
import { SLUG_PATTERN, slugify } from "@/lib/slug";

export type NewProjectState = { error?: string } | undefined;

const schema = z.object({
  name: z.string().trim().min(1, "Name is required.").max(80),
  slug: z.string().trim().optional(),
  upstream_base_url: z
    .union([z.literal(""), z.url({ protocol: /^https?$/, error: "Enter an http(s) URL." })])
    .optional(),
  data_region: z.literal("ca", { error: "Only the Canada region is available right now." }),
});

export async function createProject(_prev: NewProjectState, formData: FormData): Promise<NewProjectState> {
  const parsed = schema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message };

  const slug = parsed.data.slug ? parsed.data.slug.toLowerCase() : slugify(parsed.data.name);
  if (!SLUG_PATTERN.test(slug)) {
    return { error: "Slug must be 3–48 characters: lowercase letters, numbers and dashes." };
  }

  const { supabase, user } = await requireUser();
  // Every account gets a personal organization at sign-up (ADR-10).
  const { data: membership } = await supabase
    .from("organization_members")
    .select("org_id")
    .eq("user_id", user.id)
    .order("created_at")
    .limit(1)
    .maybeSingle();
  if (!membership) return { error: "Your account has no organization. Please contact support." };

  const { data, error } = await supabase
    .from("projects")
    .insert({
      org_id: membership.org_id,
      name: parsed.data.name,
      slug,
      upstream_base_url: parsed.data.upstream_base_url || null,
      data_region: parsed.data.data_region,
    })
    .select("id")
    .single();

  if (error) {
    if (error.code === "23505" || error.message.includes("slug is retired")) {
      return { error: "That slug is already taken." };
    }
    return { error: error.message };
  }
  redirect(`/dashboard/projects/${data.id}`);
}
