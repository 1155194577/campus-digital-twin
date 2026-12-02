const headerBytes = 8;
const sampleBytes = 4;
const noData = -32768;
const linear = (component: number) => component <= 0.04045
  ? component / 12.92
  : ((component + 0.055) / 1.055) ** 2.4;
const linear5 = Uint8Array.from({ length: 32 }, (_, i) => Math.round(linear(i / 31) * 255));
const linear6 = Uint8Array.from({ length: 64 }, (_, i) => Math.round(linear(i / 63) * 255));

export function decodeCampusPointCloud(width: number, depth: number, buffer: ArrayBuffer) {
  const data = new DataView(buffer);
  if (data.byteLength < headerBytes || data.getUint32(0) !== 0x43535031) {
    throw new Error("Invalid point cloud header");
  }
  const cols = data.getUint16(4, true), rows = data.getUint16(6, true);
  const cells = cols * rows;
  if (!cells || cols !== Math.ceil(width) || rows !== Math.ceil(depth) || data.byteLength !== headerBytes + cells * sampleBytes) {
    throw new Error("Invalid point cloud grid");
  }
  let count = 0;
  for (let p = headerBytes; p < data.byteLength; p += sampleBytes) {
    if (data.getInt16(p, true) !== noData) count++;
  }
  const positions = new Float32Array(count * 3), colors = new Uint8Array(count * 3);
  let i = 0;
  for (let cell = 0; cell < cells; cell++) {
    const p = headerBytes + cell * sampleBytes;
    const height = data.getInt16(p, true);
    if (height === noData) continue;
    const rgb = data.getUint16(p + 2, true);
    positions[i] = ((cell % cols + .5) / cols - .5) * width;
    positions[i + 1] = height / 10;
    positions[i + 2] = ((Math.floor(cell / cols) + .5) / rows - .5) * depth;
    colors[i] = linear5[rgb >> 11];
    colors[i + 1] = linear6[(rgb >> 5) & 63];
    colors[i + 2] = linear5[rgb & 31];
    i += 3;
  }
  return { positions, colors };
}

export const decodeCswPointCloud = decodeCampusPointCloud;
