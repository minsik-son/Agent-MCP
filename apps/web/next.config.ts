import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Shared workspace package shipped as TypeScript source.
  transpilePackages: ["@agent-gate/core"],
  experimental: {
    // OpenAPI specs can be up to 2 MB (pasted text + file).
    serverActions: { bodySizeLimit: "5mb" },
  },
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
