import type assetTypes from "./r2-asset-types.json";

export function assetUrl(path: `/data/${string}` | `/${keyof typeof assetTypes.exactPaths}`) {
  const base = process.env.NEXT_PUBLIC_ASSET_BASE_URL?.replace(/\/+$/, "") ?? "";
  return `${base}${path}`;
}
