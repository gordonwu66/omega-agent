import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Static export: one `out/` bundle serves both the hosted web app and the
  // Electron desktop shell (apps/desktop). No Next server at runtime.
  output: "export",
  // Emit /route/index.html so static hosts and Electron's app:// protocol map
  // directory URLs to files without server-side rewrites.
  trailingSlash: true,
  // Workspace packages ship TypeScript source; Next compiles them.
  transpilePackages: ["@omega/contracts"],
};

export default nextConfig;
