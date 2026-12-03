import type { NextConfig } from "next";
import assetTypes from "./lib/r2-asset-types.json" with { type: "json" };

const cloudflareBuild = process.env.CLOUDFLARE_BUILD === "1";
const nextConfig: NextConfig = {
  reactStrictMode: true,
  ...(cloudflareBuild ? { output: "export" } : process.env.VERCEL === "1" ? {
    async rewrites() {
      const suffixes = Object.keys(assetTypes.dataSuffixes).map(suffix => suffix.replaceAll(".", "\\.")).join("|");
      return {
        beforeFiles: [{
          source: `/data/:asset([^/]+(?:${suffixes}))`,
          destination: "https://johnny-co.tech/data/:asset",
        }, ...Object.keys(assetTypes.exactPaths).map(path => ({
          source: `/${path}`,
          destination: `https://johnny-co.tech/${path}`,
        })), { source: "/api/sql", destination: "https://johnny-co.tech/api/sql" }],
      };
    },
  } : {}),
  webpack: (config, { isServer, webpack }) => {
    config.resolve.fallback = { ...config.resolve.fallback, fs: false, path: false };
    if (!isServer) {
      config.plugins.push(new webpack.IgnorePlugin({ resourceRegExp: /^node:module$/, contextRegExp: /manifold-3d$/ }));
    }
    return config;
  },
};
export default nextConfig;
