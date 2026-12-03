export function assetUrl(path: `/data/${string}` | "/sql-wasm.wasm") {
  const base = process.env.NEXT_PUBLIC_ASSET_BASE_URL?.replace(/\/+$/, "") ?? "";
  return `${base}${path}`;
}
