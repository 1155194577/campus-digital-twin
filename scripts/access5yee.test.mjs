import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import { accessibilityKinds, deviceAttribution, deviceFacts, deviceLabel, projectDevice } from "../lib/campus-accessibility.ts";

const snapshot = JSON.parse(readFileSync(new URL("../public/data/cuhk-accessibility.json", import.meta.url), "utf8"));
const campus = JSON.parse(readFileSync(new URL("../public/data/cuhk.json", import.meta.url), "utf8"));
const community = snapshot.devices.filter(device => device.source === "access5yee");

test("snapshot carries the Access5yee community provenance", () => {
  assert.match(snapshot.communitySource, /Access5yee/);
  assert.match(snapshot.communitySource, /fypwys\.web\.app/);
  assert.match(snapshot.communityCheckedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
});

test("CUHK-area community devices use supported kinds and carry audit fields", () => {
  assert.ok(community.length > 0, "no Access5yee devices");
  const scraperKinds = new Set(JSON.parse(execFileSync("python3", ["-B", "-c", `
import json
from scripts.scrape_access5yee import KIND_MAP
print(json.dumps(list(KIND_MAP.values())))
`], { cwd: new URL("..", import.meta.url), encoding: "utf8" })));
  const [west, south, east, north] = snapshot.bbox;
  for (const device of community) {
    assert.ok(scraperKinds.has(device.kind), `${device.id} has a kind not supported by the scraper`);
    assert.ok(Object.hasOwn(accessibilityKinds, device.kind), `${device.id} has an unknown kind`);
    assert.ok(["working", "broken"].includes(device.status), `${device.id} has an invalid status`);
    assert.equal(typeof device.note, "string");
    assert.match(device.reportedAt, /^(?:\d{4}-\d{2}-\d{2}T.*)?$/);
    assert.match(device.id, /^access5yee\/.+$/);
    assert.ok(device.lat >= south && device.lat <= north && device.lon >= west && device.lon <= east, `${device.id} outside CUHK bounds`);
  }
});

test("community devices sit inside the campus frame and are not duplicated", () => {
  const halfWidth = campus.width / 2 + 5, halfDepth = campus.depth / 2 + 5;
  for (const device of community) {
    const [x, z] = projectDevice(device, campus.center);
    assert.ok(Math.abs(x) <= halfWidth && Math.abs(z) <= halfDepth, `${device.id} outside campus frame`);
  }
  const keys = community.map(device => JSON.stringify([device.name, device.lat, device.lon, device.kind]));
  assert.equal(new Set(keys).size, keys.length);
  assert.equal(new Set(community.map(device => device.id)).size, community.length);
});

test("OSM devices are untouched by the community merge", () => {
  const osm = snapshot.devices.filter(device => device.source !== "access5yee");
  assert.ok(osm.length >= 56);
  assert.ok(osm.every(device => device.id.startsWith("node/") || device.id.startsWith("way/")));
  assert.ok(osm.every(device => !device.status && !device.note && !device.reportedAt));
});

test("ramp devices render with the shared kind system", () => {
  assert.equal(accessibilityKinds.ramp.label, "Ramp");
  const ramp = { id: "access5yee/x", kind: "ramp", name: "", lat: 0, lon: 0, tags: {}, status: "broken", note: "n", reportedAt: "2025-11-28T05:56:48.738Z", source: "access5yee" };
  assert.equal(deviceLabel(ramp), "Ramp");
  assert.deepEqual(deviceFacts({ ...ramp, status: undefined, note: undefined, reportedAt: undefined, source: undefined }), []);
  const facts = deviceFacts(ramp);
  assert.deepEqual(facts[0], ["Status", "Reported broken"]);
  assert.ok(facts.some(([label, value]) => label === "Details" && value === "n"));
  assert.ok(facts.some(([label, value]) => label === "Reported" && value === "2025-11-28"));
  assert.ok(facts.some(([label, value]) => label === "Source" && value.includes("Access5yee")));
  const working = deviceFacts({ ...ramp, status: "working" });
  assert.deepEqual(working[0], ["Status", "Reported working"]);
});

test("device source links and verification notes match their data providers", () => {
  const access5yee = deviceAttribution(community[0]);
  assert.equal(access5yee.href, "https://fypwys.web.app/");
  assert.match(access5yee.note, /Unverified community report from Access5yee/);
  const osm = deviceAttribution({ id: "node/123" });
  assert.equal(osm.href, "https://www.openstreetmap.org/node/123");
  assert.match(osm.note, /OpenStreetMap contributors/);
});

test("the scraper keeps the newest report when a facility changes status", () => {
  execFileSync("python3", ["-B", "-c", `
import json
from unittest.mock import patch
from scripts import scrape_access5yee as scraper

def report(id, status, date):
    return {"name": f"facilities/{id}", "fields": {
        key: {"stringValue": value}
        for key, value in dict(name="Ramp", type="ramp", status=status, date=date,
                               latitude="22.42", longitude="114.205").items()
    }}

reports = [report("new", "broken", "2025-11-28T06:00:00Z"),
           report("old", "working", "2025-11-27T06:00:00Z")]
with patch.object(scraper, "firestore_key", return_value="fixture"), \\
     patch.object(scraper, "fetch", return_value=json.dumps({"documents": reports}).encode()):
    devices = scraper.community_devices()
assert [(device["id"], device["status"]) for device in devices] == [("access5yee/new", "broken")]
`], { cwd: new URL("..", import.meta.url) });
});

test("scraper fetch errors do not disclose the API key", () => {
  execFileSync("python3", ["-B", "-c", `
from unittest.mock import patch
from scripts import scrape_access5yee as scraper

url = scraper.FIRESTORE + "fixture-api-key"
with patch.object(scraper.urllib.request, "urlopen", side_effect=ValueError(url)), \\
     patch.object(scraper.time, "sleep"):
    try:
        scraper.fetch(url)
    except RuntimeError as error:
        assert "firestore.googleapis.com" in str(error)
        assert "fixture-api-key" not in str(error)
    else:
        raise AssertionError("fetch should fail")
`], { cwd: new URL("..", import.meta.url) });
});

test("the scraper merges reports from every Firestore page", () => {
  execFileSync("python3", ["-B", "-c", `
import json
from urllib.parse import parse_qs, urlsplit
from unittest.mock import patch
from scripts import scrape_access5yee as scraper

def report(id, name):
    return {"name": f"facilities/{id}", "fields": {
        key: {"stringValue": value}
        for key, value in dict(name=name, type="ramp", status="working",
                               latitude="22.42", longitude="114.205").items()
    }}

pages = [
    {"documents": [report("first", "First Ramp")], "nextPageToken": "cursor+/="},
    {"nextPageToken": "last"},
    {"documents": [report("last", "Last Ramp")]},
]
with patch.object(scraper, "firestore_key", return_value="fixture") as get_key, \\
     patch.object(scraper, "fetch", side_effect=[json.dumps(page).encode() for page in pages]) as fetch:
    assert [device["id"] for device in scraper.community_devices()] == ["access5yee/first", "access5yee/last"]
    queries = [parse_qs(urlsplit(call.args[0]).query) for call in fetch.call_args_list]
    assert [query.get("pageToken", []) for query in queries] == [[], ["cursor+/="], ["last"]]
    assert all(query["key"] == ["fixture"] and query["pageSize"] == ["200"] for query in queries)
    get_key.assert_called_once()
`], { cwd: new URL("..", import.meta.url) });
});

test("refreshing OpenStreetMap preserves Access5yee devices and provenance", () => {
  execFileSync("python3", ["-B", "-c", `
import io
import json
import sys
from contextlib import redirect_stderr
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from scripts import scrape_cuhk_accessibility as scraper

osm = b'<osm><node id="2" lat="22.42" lon="114.205"><tag k="highway" v="elevator"/></node></osm>'
community = {"id": "access5yee/ramp", "kind": "ramp", "source": "access5yee", "note": "斜坡"}
provenance = {"communitySource": "Access5yee", "communityCheckedAt": "2025-11-28T06:00:00Z"}
with TemporaryDirectory() as folder:
    path = Path(folder) / "accessibility.json"
    with patch.object(scraper, "fetch", return_value=osm), patch.object(sys, "argv", ["scraper", str(path)]):
        scraper.main()
        initial = json.loads(path.read_text(encoding="utf-8"))
        assert [device["id"] for device in initial["devices"]] == ["node/2"]
        assert not any(key in initial for key in provenance)
        existing = json.dumps({
            "devices": [{"id": "node/1", "kind": "lift"}, community],
            "buildings": {"way/1": "yes"},
            **provenance,
        })
        for encoding in ("utf-8", "utf-8-sig"):
            path.write_text(existing, encoding=encoding)
            stderr = io.StringIO()
            with redirect_stderr(stderr):
                scraper.main()
            refreshed = json.loads(path.read_text(encoding="utf-8"))
            assert refreshed["devices"] == initial["devices"] + [community]
            assert refreshed["buildings"] == {}
            assert {key: refreshed[key] for key in provenance} == provenance
            assert not stderr.getvalue()
        for invalid in (b"", b"{invalid", bytes([255])):
            path.write_bytes(invalid)
            stderr = io.StringIO()
            with redirect_stderr(stderr):
                scraper.main()
            rebuilt = json.loads(path.read_text(encoding="utf-8"))
            assert rebuilt["devices"] == initial["devices"]
            assert not any(key in rebuilt for key in provenance)
            assert "warning:" in stderr.getvalue()
            assert "rebuilding without preserved community data" in stderr.getvalue()
`], { cwd: new URL("..", import.meta.url) });
});
