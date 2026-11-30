import type { NextConfig } from "next";
const nextConfig: NextConfig = {
  reactStrictMode: true,
  ...(process.env.CLOUDFLARE_BUILD === "1" ? { output: "export" } : {}),
  webpack: config => {
    config.resolve.fallback = { ...config.resolve.fallback, fs: false, path: false };
    return config;
  },
};
export default nextConfig;
