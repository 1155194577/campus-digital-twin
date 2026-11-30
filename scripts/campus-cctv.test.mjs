import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { CCTV_REFRESH_MS, cameraFacts, cameraImageUrl, cameraLabel, cctvCampusIds, projectCamera } from "../lib/campus-cctv.ts";

const snapshot = JSON.parse(readFileSync(new URL("../public/data/td-cctv.json", import.meta.url), "utf8"));

test("the CCTV snapshot carries Transport Department provenance", () => {
  assert.equal(snapshot.id, "td-cctv");
  assert.deepEqual(snapshot.campusIds, ["cuhk", "hkstp"]);
  assert.ok(!Number.isNaN(Date.parse(snapshot.fetchedAt)), "fetchedAt");
  assert.match(snapshot.source, /static\.data\.gov\.hk\/td\/traffic-snapshot-images/);
  assert.equal(snapshot.bbox.length, 4);
  assert.match(snapshot.attribution, /Transport Department/);
});

test("every camera is a valid live-image camera in the campus region", () => {
  const [west, south, east, north] = snapshot.bbox;
  assert.ok(snapshot.cameras.length >= 25, `only ${snapshot.cameras.length} cameras`);
  const ids = new Set();
  for (const camera of snapshot.cameras) {
    assert.match(camera.id, /^[A-Z0-9]+$/, camera.id);
    assert.ok(!ids.has(camera.id), `duplicate camera ${camera.id}`);
    ids.add(camera.id);
    assert.ok(camera.name.length > 0, "name");
    assert.ok(camera.localName && camera.localName.length > 0, `localName for ${camera.id}`);
    assert.ok(!/\[(|[A-Z0-9]+)\]\s*$/.test(camera.name), `key suffix left in ${camera.name}`);
    assert.ok(!/bound/.test(camera.name), `direction left in ${camera.name}`);
    assert.ok(camera.direction === null || /^(North|South|East|West)bound$/.test(camera.direction), camera.direction);
    assert.ok(south <= camera.lat && camera.lat <= north, `lat ${camera.lat}`);
    assert.ok(west <= camera.lon && camera.lon <= east, `lon ${camera.lon}`);
    assert.equal(camera.url, `https://tdcctv.data.one.gov.hk/${camera.id}.JPG`);
  }
});

test("the snapshot covers the approach roads of both campuses", () => {
  const names = snapshot.cameras.map(camera => camera.name);
  assert.ok(names.some(name => name.includes("University Avenue")), "University Avenue (CUHK)");
  assert.ok(names.some(name => name.includes("University MTR Station")), "University MTR Station (CUHK)");
  assert.ok(names.some(name => name.includes("Ma Liu Shui Interchange")), "Ma Liu Shui Interchange");
  assert.ok(names.some(name => name.includes("Tate's Cairn Highway")), "Tate's Cairn Highway approach");
  const universityAvenue = snapshot.cameras.find(camera => camera.name.includes("University Avenue"));
  const cuhkCenter = [22.419225, 114.206575];
  const [x, z] = projectCamera(universityAvenue, cuhkCenter);
  assert.ok(Math.hypot(x, z) < 400, `University Avenue camera is ${Math.round(Math.hypot(x, z))} m from the CUHK center`);
});

test("camera directions survive a trailing camera key in the source description", () => {
  assert.equal(snapshot.cameras.find(camera => camera.id === "TDSTPR10013")?.direction, "Southbound");
  assert.equal(snapshot.cameras.find(camera => camera.id === "TDSTPR20011")?.direction, "Northbound");
});

test("camera helpers describe and project cameras", () => {
  const camera = snapshot.cameras.find(item => item.id === "TDSTPR20013");
  assert.equal(cameraLabel(camera), "Tai Po Road - Ma Liu Shui near University MTR Station · Northbound");
  const directional = snapshot.cameras.find(item => item.direction);
  if (directional) assert.equal(cameraLabel(directional), `${directional.name} · ${directional.direction}`);
  const facts = cameraFacts(camera);
  assert.deepEqual(facts[0], ["Camera", "TDSTPR20013"]);
  assert.ok(facts.some(([term, value]) => term === "District" && value === camera.district));
  assert.ok(facts.some(([term]) => term === "Snapshot"));
  const [x, z] = projectCamera({ lat: 22.419225, lon: 114.206575 }, [22.419225, 114.206575]);
  assert.equal(x, 0);
  assert.equal(z, 0);
  const east = projectCamera({ lat: 22.419225, lon: 114.207575 }, [22.419225, 114.206575]);
  assert.ok(east[0] > 100 && Math.abs(east[1]) < 1);
});

test("each new snapshot request for the same camera has a unique cache key", () => {
  const camera = snapshot.cameras[0];
  const urls = Array.from({ length: 3 }, () => new URL(cameraImageUrl(camera)));
  const keys = urls.map(url => {
    assert.equal(url.origin + url.pathname, camera.url);
    return url.searchParams.get("v");
  });
  assert.ok(keys.every(Boolean));
  assert.equal(new Set(keys).size, urls.length);
});

test("the CCTV layer is wired into the app and scene", () => {
  const app = readFileSync(new URL("../components/campus-app.tsx", import.meta.url), "utf8");
  const scene = readFileSync(new URL("../components/campus-scene.tsx", import.meta.url), "utf8");
  assert.match(app, /Traffic cameras/);
  assert.match(app, /loadCctvCameras/);
  assert.match(app, /CCTV_REFRESH_MS/);
  assert.match(app, /cctv-card/);
  assert.match(app, /cctv-snapshot/);
  assert.match(app, /data\.gov\.hk\/en-data\/dataset\/hk-td-tis_2-traffic-snapshot-images/);
  assert.match(scene, /cctv-marker/);
  assert.match(scene, /updateCctvMarkers/);
  assert.match(scene, /onSelectCamera/);
  assert.ok(cctvCampusIds.has("cuhk") && cctvCampusIds.has("hkstp"));
  assert.equal(typeof CCTV_REFRESH_MS, "number");
});
