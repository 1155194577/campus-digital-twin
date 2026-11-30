import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const audit = JSON.parse(readFileSync(new URL("../public/data/cuhk-hostels.json", import.meta.url), "utf8"));
const campus = JSON.parse(readFileSync(new URL("../public/data/cuhk.json", import.meta.url), "utf8"));
const byId = new Map(campus.features.map(feature => [feature.id, feature]));

const COLLEGES = [
  "Chung Chi College", "Morningside College", "New Asia College", "United College",
  "Shaw College", "S.H. Ho College", "C.W. Chu College", "Lee Woo Sing College",
  "Wu Yee Sun College",
];

test("the audit covers all nine colleges with provenance", () => {
  assert.deepEqual(audit.colleges.map(college => college.college).sort(), [...COLLEGES].sort());
  for (const college of audit.colleges) {
    assert.ok(college.collegeZh, `${college.college}: missing Chinese name`);
    assert.ok(college.hostels.length >= 1, `${college.college}: no hostels`);
    assert.ok(college.sources.length >= 1, `${college.college}: no source`);
    for (const source of college.sources) {
      assert.match(source.url, /^https:/);
      assert.match(source.checkedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
      assert.equal(source.ok, true, `${college.college}: source fetch recorded as failed`);
    }
  }
  assert.match(audit.fetchedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
});

test("official capacities are recorded where the colleges publish them", () => {
  const byName = new Map(audit.colleges.map(college => [college.college, college]));
  for (const [college, places] of [
    ["Chung Chi College", 1448], ["Morningside College", 300], ["New Asia College", 1470],
    ["United College", 1551], ["S.H. Ho College", 600], ["Lee Woo Sing College", 632],
    ["Wu Yee Sun College", 604],
  ]) {
    assert.equal(byName.get(college).capacity?.places, places, college);
  }
  const chungChi = byName.get("Chung Chi College");
  assert.equal(chungChi.hostels.reduce((sum, hostel) => sum + hostel.places, 0), 1448);
  const newAsia = byName.get("New Asia College");
  assert.equal(newAsia.hostels.reduce((sum, hostel) => sum + hostel.places, 0), 1470);
});

test("every official hostel resolves to a mapped building or a documented college feature", () => {
  const unmapped = [];
  for (const college of audit.colleges) {
    for (const hostel of college.hostels) {
      if (!hostel.osmId) {
        unmapped.push(`${college.college}: ${hostel.name}`);
        continue;
      }
      const feature = byId.get(hostel.osmId);
      assert.ok(feature, `${hostel.osmId} (${college.college} ${hostel.name}) missing from cuhk.json`);
      if (feature.category === "dormitory") continue;
      assert.match(feature.locationNote ?? "", /hostel/i,
        `${feature.id} (${hostel.name}) is neither a dormitory nor carries a hostel note`);
    }
  }
  assert.deepEqual(unmapped, [
    "Wu Yee Sun College: Wu Yee Sun College Student Hostel East Block",
    "Wu Yee Sun College: Wu Yee Sun College Student Hostel West Block",
  ]);
});

test("fully residential and previously unmapped hostels are enriched in the campus snapshot", () => {
  const cwChu = byId.get("way/194547399");
  assert.equal(cwChu.category, "dormitory", "C.W. Chu College premises are its hostel");
  assert.match(cwChu.locationNote, /fully residential/i);
  const wenLanTang = byId.get("way/135904506");
  assert.equal(wenLanTang.category, "dormitory", "Shaw College Wen Lan Tang is a hostel");
  const shawZh = audit.colleges.find(college => college.college === "Shaw College")
    .hostels.find(hostel => hostel.osmId === "way/135904506").nameZh;
  assert.equal(wenLanTang.localName, shawZh);
  const morningside = byId.get("way/230185998");
  assert.match(morningside.locationNote, /300 undergraduates/);
  const wuYeeSun = byId.get("way/194547401");
  assert.match(wuYeeSun.locationNote, /604 places/);
});

test("mapped hostel buildings carry their official place count as a location note", () => {
  const expected = {
    "way/135021152": 99, "way/135021155": 291, "way/135018853": 200, "way/135018848": 108,
    "way/107139028": 211, "way/107139029": 203, "way/135311810": 66, "way/135018845": 111,
    "way/135313705": 57, "way/135018852": 102, "way/174133698": 300, "way/174133703": 300,
    "way/134408687": 345, "way/174133712": 226, "way/134409115": 284, "way/134409111": 315,
    "way/1243363293": 300,
  };
  for (const [id, places] of Object.entries(expected)) {
    assert.match(byId.get(id).locationNote, new RegExp(`${places} places`), id);
  }
});

test("the audit keeps the non-hostel lookalike documented", () => {
  const wuYeeSun = audit.colleges.find(college => college.college === "Wu Yee Sun College");
  const note = wuYeeSun.notes.join(" ");
  assert.match(note, /House of Sunny Living/);
  assert.match(note, /not a hostel/);
  const sunnyLiving = byId.get("way/544797036");
  assert.notEqual(sunnyLiving.category, "dormitory", "如日坊 is a wellness programme venue, not a hostel");
});
