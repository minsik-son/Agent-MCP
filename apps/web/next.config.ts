import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Cache Components is left off for the MVP: every console page reads the
  // Supabase session, so pages are dynamic anyway. Revisit once the console
  // has public, cacheable pages (landing, directory).
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
