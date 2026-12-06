import assetTypes from "../lib/r2-asset-types.json" with { type: "json" };

interface ObjectMetadata {
  size: number;
  httpEtag: string;
  writeHttpMetadata(headers: Headers): void;
}

type ByteRange = { offset: number; length: number };

export interface AssetBucket {
  get(key: string, options?: { range: ByteRange }): Promise<(ObjectMetadata & { body: ReadableStream }) | null>;
  head(key: string): Promise<ObjectMetadata | null>;
}

const singleRange = /^bytes=(\d*)-(\d*)$/i;

function resolveRange(start: string, end: string, size: number): ByteRange | undefined {
  const offset = start ? Number(start) : Math.max(0, size - Number(end));
  const last = start && end ? Math.min(Number(end), size - 1) : size - 1;
  if (offset >= size || offset > last) return;
  return { offset, length: last - offset + 1 };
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
  const video = type.startsWith("video/");
  if (video) headers.set("Accept-Ranges", "bytes");
  const notFound = () => new Response(null, { status: 404, headers });
  const requestedRange = video && request.method === "GET" && singleRange.exec(request.headers.get("Range") ?? "");
  let range: ByteRange | undefined;
  let total: number | undefined;
  if (requestedRange && (requestedRange[1] || requestedRange[2])) {
    const metadata = await bucket.head(key);
    if (!metadata) return notFound();
    const ifRange = request.headers.get("If-Range");
    if (!ifRange || ifRange === metadata.httpEtag) {
      total = metadata.size;
      range = resolveRange(requestedRange[1], requestedRange[2], total);
      if (!range) {
        headers.set("Content-Range", `bytes */${total}`);
        return new Response(null, { status: 416, headers });
      }
    }
  }
  const object = request.method === "HEAD" ? await bucket.head(key) : range ? await bucket.get(key, { range }) : await bucket.get(key);
  if (!object) return notFound();
  object.writeHttpMetadata(headers);
  if (!headers.has("Content-Type")) headers.set("Content-Type", type);
  headers.set("Content-Length", String(range?.length ?? object.size));
  headers.set("ETag", object.httpEtag);
  if (range) headers.set("Content-Range", `bytes ${range.offset}-${range.offset + range.length - 1}/${total}`);
  return new Response("body" in object ? object.body as ReadableStream : null, { status: range ? 206 : 200, headers });
}
