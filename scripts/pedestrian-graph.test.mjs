import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createCampusDb, runSelect } from "../lib/campus-sql.ts";
import { decodeCampusTerrain, terrainHeight } from "../lib/campus-terrain.ts";
import { buildWalkingGraph } from "../lib/walking-route.ts";

const read = name => readFileSync(new URL(`../public/data/${name}`, import.meta.url));
const json = name => JSON.parse(read(name));

for (const campusId of ["cuhk", "hkstp"]) {
  test(`${campusId} pedestrian snapshot matches routing topology and campus terrain`, () => {
    const campus = json(`${campusId}.json`);
    const { nodes, edges, componentSizes, ...metadata } = json(`${campusId}-pedestrian-graph.json`);
    assert.deepEqual(metadata, { campusId, center: campus.center, fetchedAt: campus.fetchedAt });
    const routing = buildWalkingGraph(campus);
    const { buffer, byteOffset, byteLength } = read(`${campusId}-terrain.bin`);
    const terrain = decodeCampusTerrain(campus.width, campus.depth, buffer.slice(byteOffset, byteOffset + byteLength));
    assert.equal(edges.length, routing.segments.length);
    for (const [i, edge] of edges.entries()) {
      const { from, to, length, a, b, way } = routing.segments[i];
      assert.deepEqual([edge.fromNode, edge.toNode, edge.sourceWay, edge.highway], [from, to, way.id, way.category]);
      assert.deepEqual([nodes[from].point, nodes[to].point], [a, b]);
      assert.ok(Math.abs(edge.lengthM - length) <= .00051);
      const fromHeight = nodes[from].groundElevationM, toHeight = nodes[to].groundElevationM;
      if (fromHeight === null || toHeight === null) assert.equal(edge.groundGradePct, null);
      else assert.ok(Math.abs(edge.groundGradePct - 100 * (toHeight - fromHeight) / length) <= .00501);
    }
    const remaining = new Set(Object.keys(nodes));
    const sizes = [];
    for (const [id, node] of Object.entries(nodes)) {
      const [x, z] = node.point;
      if (Math.abs(x) <= campus.width / 2 && Math.abs(z) <= campus.depth / 2) {
        assert.ok(Math.abs(node.groundElevationM - terrainHeight(terrain, x, z)) <= .00505);
      } else assert.equal(node.groundElevationM, null);
      if (!remaining.delete(id)) continue;
      const pending = [id];
      let size = 0;
      while (pending.length) {
        const next = pending.pop();
        assert.equal(nodes[next].component, node.component);
        size++;
        for (const { to } of routing.edges.get(next)) if (remaining.delete(to)) pending.push(to);
      }
      assert.equal(sizes[node.component - 1], undefined);
      sizes[node.component - 1] = size;
    }
    assert.deepEqual(sizes, componentSizes);
  });
}

test("SQL portal loads both pedestrian tables with joinable OSM identifiers", async () => {
  const campus = json("cuhk.json"), pedestrianGraph = json("cuhk-pedestrian-graph.json");
  const db = await createCampusDb({ campus, pedestrianGraph });
  try {
    const nodes = runSelect(db, "SELECT COUNT(*) FROM pedestrian_nodes");
    assert.deepEqual(nodes.rows, [[Object.keys(pedestrianGraph.nodes).length]]);
    const edges = runSelect(db, "SELECT COUNT(*) FROM pedestrian_edges e JOIN pedestrian_nodes a ON e.from_node = a.id JOIN pedestrian_nodes b ON e.to_node = b.id WHERE a.component = b.component");
    assert.deepEqual(edges.rows, [[pedestrianGraph.edges.length]]);
    const lifts = runSelect(db, "SELECT COUNT(*) FROM pedestrian_nodes WHERE lift = 1");
    assert.ok(lifts.rows[0][0] > 0);
  } finally {
    db.close();
  }
});
