export const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
export const supabaseKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
export const siteUrl = process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000";
export const gatewayUrl = process.env.NEXT_PUBLIC_GATEWAY_URL ?? "http://localhost:8787";

/** Public issuer URL of the authorization server (apps/auth), shown in setup instructions. */
export const authUrl = process.env.NEXT_PUBLIC_AUTH_URL ?? "http://localhost:8788";
/** Server-only: where server actions reach apps/auth's internal API. */
export const authInternalUrl = process.env.AUTH_INTERNAL_URL ?? authUrl;

export const isSupabaseConfigured = Boolean(supabaseUrl && supabaseKey);

export function requireSupabaseEnv(): { url: string; key: string } {
  if (!supabaseUrl || !supabaseKey) {
    throw new Error(
      "Supabase is not configured. Copy apps/web/.env.example to apps/web/.env.local and fill it in.",
    );
  }
  return { url: supabaseUrl, key: supabaseKey };
}
