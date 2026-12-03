import assetTypes from "../lib/r2-asset-types.json" with { type: "json" };

interface ObjectMetadata {
  size: number;
  httpEtag: string;
  writeHttpMetadata(headers: Headers): void;
}

export interface AssetBucket {
  get(key: string): Promise<(ObjectMetadata & { body: ReadableStream }) | null>;
  head(key: string): Promise<ObjectMetadata | null>;
}

export async function fetchR2Asset(request: Request, bucket?: AssetBucket) {
  if (!bucket) return;
  const { pathname } = new URL(request.url);
  const key = pathname.slice(1);
  const type = Object.entries(assetTypes.exactPaths).find(([path]) => path === key)?.[1] ??
    (/^\/data\/[\w.-]+$/.test(pathname)
      ? Object.entries(assetTypes.dataSuffixes).find(([suffix]) => pathname.endsWith(suffix))?.[1]
      : undefined);
  if (!type) return;

  const headers = new Headers({ "Access-Control-Allow-Origin": "*" });
  if (request.method !== "GET" && request.method !== "HEAD") {
    headers.set("Allow", "GET, HEAD");
    return new Response(null, { status: 405, headers });
  }
  const object = request.method === "HEAD" ? await bucket.head(key) : await bucket.get(key);
  if (!object) return new Response(null, { status: 404, headers });
  object.writeHttpMetadata(headers);
  if (!headers.has("Content-Type")) headers.set("Content-Type", type);
  headers.set("Content-Length", String(object.size));
  headers.set("ETag", object.httpEtag);
  return new Response("body" in object ? object.body as ReadableStream : null, { headers });
}
