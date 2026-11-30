import type { NextConfig } from "next";
const nextConfig: NextConfig = {
  reactStrictMode: true,
  ...(process.env.CLOUDFLARE_BUILD === "1" ? { output: "export" } : {}),
  webpack: (config, { isServer, webpack }) => {
    config.resolve.fallback = { ...config.resolve.fallback, fs: false, path: false };
    if (!isServer) {
      config.plugins.push(new webpack.IgnorePlugin({ resourceRegExp: /^node:module$/, contextRegExp: /manifold-3d$/ }));
    }
    return config;
  },
};
export default nextConfig;
