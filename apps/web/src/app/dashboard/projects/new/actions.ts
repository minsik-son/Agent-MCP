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
  data_region: z.enum(["ca", "us", "kr"]),
});

export async function createProject(_prev: NewProjectState, formData: FormData): Promise<NewProjectState> {
  const parsed = schema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message };

  const slug = parsed.data.slug ? parsed.data.slug.toLowerCase() : slugify(parsed.data.name);
  if (!SLUG_PATTERN.test(slug)) {
    return { error: "Slug must be 3–48 characters: lowercase letters, numbers and dashes." };
  }

  const { supabase } = await requireUser();
  const { data, error } = await supabase
    .from("projects")
    .insert({
      name: parsed.data.name,
      slug,
      upstream_base_url: parsed.data.upstream_base_url || null,
      data_region: parsed.data.data_region,
    })
    .select("id")
    .single();

  if (error) {
    return { error: error.code === "23505" ? "That slug is already taken." : error.message };
  }
  redirect(`/dashboard/projects/${data.id}`);
}
