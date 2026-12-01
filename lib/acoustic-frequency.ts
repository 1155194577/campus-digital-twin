import type { BarrierLayout } from "./acoustic-metasurface.ts";

export function spongeDamping(column: number, columns: number, width: number) {
  const distance = Math.min(column, columns - column - 1);
  return distance < width ? 1 - Math.fround(0.5 * (1 - distance / width) ** 2) : 1;
}

type Complex = readonly [number, number];
const zero: Complex = [0, 0];
const one: Complex = [1, 0];
const real = (x: number): Complex => [x, 0];
const add = (a: Complex, b: Complex): Complex => [a[0] + b[0], a[1] + b[1]];
const sub = (a: Complex, b: Complex): Complex => [a[0] - b[0], a[1] - b[1]];
const scale = (a: Complex, x: number): Complex => [a[0] * x, a[1] * x];
const mul = (a: Complex, b: Complex): Complex => [a[0] * b[0] - a[1] * b[1], a[0] * b[1] + a[1] * b[0]];
const div = (a: Complex, b: Complex): Complex => {
  const norm = b[0] ** 2 + b[1] ** 2;
  return [(a[0] * b[0] + a[1] * b[1]) / norm, (a[1] * b[0] - a[0] * b[1]) / norm];
};

function factorLine(mass: Complex[], face: Complex[], xs: number[], transverse: number) {
  const diagonal: Complex[] = [];
  const upper: Complex[] = [];
  for (let i = 0; i < xs.length; i++) {
    const x = xs[i];
    const left = i > 0 ? face[x] : zero;
    const right = i + 1 < xs.length ? face[xs[i + 1]] : zero;
    const pressure = add(mass[x], scale(face[x], transverse));
    const pivot = add(add(pressure, left), right);
    diagonal.push(i > 0 ? add(pivot, mul(left, upper[i - 1])) : pivot);
    upper.push(div(scale(right, -1), diagonal[i]));
  }
  return (source: number) => {
    const response: Complex[] = [];
    for (let i = 0; i < xs.length; i++) {
      const rhs = i === source ? one : zero;
      response.push(div(i > 0 ? add(rhs, mul(face[xs[i]], response[i - 1])) : rhs, diagonal[i]));
    }
    for (let i = xs.length - 2; i >= 0; i--) response[i] = sub(response[i], mul(upper[i], response[i + 1]));
    return response;
  };
}

type Port = { node: number; y: number; side: 0 | 1 };

export function createPressureTransfer(layout: BarrierLayout) {
  const { columns, rows, barrierStart, barrierEnd, solid, sourceColumn, receiverColumn, spongeWidth, dt } = layout;
  const width = barrierEnd - barrierStart;
  const cellToNode = new Int32Array(columns * rows).fill(-1);
  const cells: number[] = [];
  for (let y = 0; y < rows; y++) {
    for (let x = barrierStart; x < barrierEnd; x++) {
      const cell = y * columns + x;
      if (!solid[cell]) {
        cellToNode[cell] = cells.length;
        cells.push(cell);
      }
    }
  }
  const neighbors = cells.map(cell => [
    cell - 1, cell + 1, (cell + (rows - 1) * columns) % solid.length, (cell + columns) % solid.length,
  ].map(next => cellToNode[next]).filter(next => next >= 0));
  const ports: Port[] = [];
  cells.forEach((cell, node) => {
    const x = cell % columns, y = Math.floor(cell / columns);
    if (x === barrierStart) ports.push({ node, y, side: 1 });
    if (x === barrierEnd - 1) ports.push({ node, y, side: 0 });
  });
  const exterior = Array.from({ length: columns - width }, (_, i) =>
    (barrierEnd + i) % columns);
  // Start both lines at the outlet so the source and receiver indices match in the open reference.
  const empty = Array.from({ length: columns }, (_, i) => (barrierEnd + i) % columns);
  const source = exterior.indexOf(sourceColumn);
  const receiver = exterior.indexOf(receiverColumn);
  const last = exterior.length - 1;
  const damping = Array.from({ length: columns }, (_, x) => spongeDamping(x, columns, spongeWidth));
  const modes = Array.from({ length: Math.floor(rows / 2) + 1 }, (_, mode) => {
    const theta = 2 * Math.PI * mode / rows;
    return {
      eigenvalue: 4 * Math.sin(theta / 2) ** 2,
      weights: ports.map(a => ports.map(b =>
        Math.cos(theta * (a.y - b.y)) * (mode === 0 || mode * 2 === rows ? 1 : 2) / rows)),
    };
  });

  return (frequency: number) => {
    // Taking the harmonic response of the staggered update gives a weighted pressure Laplacian.
    const omega = 2 * Math.PI * frequency * dt * 1e-6;
    const z: Complex = [Math.cos(omega), Math.sin(omega)];
    const delta = sub(z, one);
    const courantSquared = layout.courantNumber ** 2;
    const interiorMass = -4 * Math.sin(omega / 2) ** 2 / courantSquared;
    const impedanceScale = div(delta, scale(z, courantSquared));
    const mass = damping.map(d => d === 1 ? real(interiorMass) : mul(sub(scale(z, 1 / d), one), impedanceScale));
    const face = damping.map(d => d === 1 ? one : div(scale(delta, d), sub(z, real(d))));

    // Close the periodic reference line with a rank-one correction at the cut.
    const referenceLine = factorLine(mass, face, empty, 0);
    const openReference = referenceLine(source);
    const emptyLast = empty.length - 1;
    const leftReference = referenceLine(0);
    const rightReference = referenceLine(emptyLast);
    const wrap = face[empty[0]];
    const endDifference = (trace: Complex[]) => sub(trace[0], trace[emptyLast]);
    const wrapFlux = div(mul(wrap, endDifference(openReference)),
      add(one, mul(wrap, sub(endDifference(leftReference), endDifference(rightReference)))));
    const reference = sub(openReference[receiver],
      mul(wrapFlux, sub(leftReference[receiver], rightReference[receiver])));

    // Eliminate the exterior in transverse Fourier modes. Only the aperture pressures couple modes.
    const exteriorLine = factorLine(mass, face, exterior, 0);
    const incident = exteriorLine(source);
    const zeroMode = [exteriorLine(0), exteriorLine(last)];
    const portResponse = ports.map(() => ports.map(() => zero));
    const endpoint = [0, last];
    for (const [k, mode] of modes.entries()) {
      const line = k === 0 ? null : factorLine(mass, face, exterior, mode.eigenvalue);
      const responses = line ? [line(0), line(last)] : zeroMode;
      ports.forEach((a, i) => ports.forEach((b, j) => {
        portResponse[i][j] = add(portResponse[i][j], scale(responses[b.side][endpoint[a.side]], mode.weights[i][j]));
      }));
    }

    const flux = solveInterior(neighbors, ports, interiorMass, portResponse, ports.map(p => incident[endpoint[p.side]]));
    const transmitted = ports.reduce((sum, port, i) =>
      add(sum, scale(mul(flux[i], zeroMode[port.side][receiver]), 1 / rows)), incident[receiver]);
    return Math.hypot(...transmitted) / Math.hypot(...reference);
  };
}

function solveInterior(
  neighbors: number[][], ports: Port[], mass: number, response: Complex[][], incident: Complex[],
) {
  const count = neighbors.length;
  const coupling = neighbors.map(nodes => new Map(nodes.map(node => [node, real(-1)])));
  const diagonal = neighbors.map(nodes => real(nodes.length + mass));
  const rhs = neighbors.map(() => zero);
  // Each aperture flux equals the interior pressure minus the exterior pressure at that port.
  for (const [i, port] of ports.entries()) {
    coupling.push(new Map([[port.node, one]]));
    coupling[port.node].set(count + i, one);
    ports.forEach((_, j) => {
      if (i !== j) coupling[count + i].set(count + j, scale(response[i][j], -1));
    });
    diagonal.push(sub(real(-1), response[i][i]));
    rhs.push(incident[i]);
  }

  const buckets = Array.from({ length: coupling.length }, () => new Set<number>());
  for (let i = 0; i < count; i++) buckets[coupling[i].size].add(i);
  function eliminate(node: number) {
    const edges = [...coupling[node]];
    for (const [i, coefficient] of edges) {
      const row = coupling[i];
      if (i < count) buckets[row.size].delete(i);
      row.delete(node);
      const ratio = div(coefficient, diagonal[node]);
      diagonal[i] = sub(diagonal[i], mul(ratio, coefficient));
      rhs[i] = sub(rhs[i], mul(ratio, rhs[node]));
      for (const [j, other] of edges) {
        if (j !== i) row.set(j, sub(row.get(j) ?? zero, mul(ratio, other)));
      }
      if (i < count) buckets[row.size].add(i);
    }
  }
  // A minimum-degree order keeps the narrow folded channel sparse; only the small port block remains.
  for (let remaining = count; remaining > 0; remaining--) {
    const bucket = buckets.find(b => b.size > 0)!;
    const node = bucket.values().next().value!;
    bucket.delete(node);
    eliminate(node);
  }
  for (let i = count; i < coupling.length; i++) eliminate(i);
  const flux = ports.map(() => zero);
  for (let i = flux.length - 1; i >= 0; i--) {
    const node = count + i;
    let value = rhs[node];
    for (const [j, coefficient] of coupling[node]) value = sub(value, mul(coefficient, flux[j - count]));
    flux[i] = div(value, diagonal[node]);
  }
  return flux;
}
