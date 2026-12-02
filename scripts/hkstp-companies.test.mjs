import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const snapshot = JSON.parse(readFileSync(new URL("../public/data/hkstp-companies.json", import.meta.url), "utf8"));
const { companies } = snapshot;

test("snapshot records its provenance", () => {
  assert.equal(snapshot.id, "hkstp-companies");
  assert.match(snapshot.fetchedAt, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(snapshot.source, "https://www.hkstp.org/en/directory");
  assert.match(snapshot.attribution, /Hong Kong Science & Technology Parks Corporation/);
});

test("the full directory is captured with names, clusters and profile links", () => {
  assert.ok(companies.length >= 1200, `only ${companies.length} companies`);
  const names = new Set(companies.map(company => company.name));
  assert.equal(names.size, companies.length, "duplicate company names");
  const folded = name => name.toLowerCase();
  assert.deepEqual(companies, [...companies].sort((a, b) => folded(a.name) < folded(b.name) ? -1 : folded(a.name) > folded(b.name) ? 1 : 0));
  for (const company of companies) {
    assert.ok(company.name.trim().length > 0);
    assert.ok(Array.isArray(company.categories) && company.categories.length > 0, company.name);
    assert.equal(company.url ?? "", company.url, `${company.name} url must be a plain string`);
    if (company.url) assert.match(company.url, /^https:\/\/www\.hkstp\.org\/en\/directory\//, company.name);
  }
});

test("the technology clusters match the published directory", () => {
  const counts = new Map();
  for (const company of companies) {
    for (const category of company.categories) counts.set(category, (counts.get(category) ?? 0) + 1);
  }
  assert.equal(counts.get("Information Communications Technology"), 460);
  assert.equal(counts.get("Biomedical Technology"), 294);
  assert.equal(counts.get("Electronics"), 206);
  assert.equal(counts.get("Green Technology"), 188);
  assert.equal(counts.get("InnoHK"), 22);
});

test("profile addresses resolve to HKSTP buildings", () => {
  const addressed = companies.filter(company => company.address);
  assert.ok(addressed.length >= 400, `only ${addressed.length} addresses`);
  for (const company of companies) {
    if (company.address) {
      assert.ok(company.address.length >= 5, company.name);
      assert.equal(typeof company.building === "string" || company.building === null, true, `${company.name} building must be a string or null`);
    } else {
      assert.equal(company.building, null, company.name);
    }
    if (company.building) {
      assert.match(company.building, /^(Building [0-9]+[A-Z]|InnoCentre|InnoCell|Charles K\. Kao Auditorium)$/, company.name);
      assert.ok(company.address.toLowerCase().includes(company.building.toLowerCase()) || /science park/i.test(company.address), company.name);
    }
  }
  const counts = new Map();
  for (const company of addressed) {
    if (company.building) counts.set(company.building, (counts.get(company.building) ?? 0) + 1);
  }
  assert.equal(counts.get("Building 19W"), 201);
  assert.equal(counts.get("InnoCentre"), 31);
  const river = companies.find(company => company.name === "01River Limited");
  assert.match(river.address, /Unit 926, 9\/F, Building 19W/);
  assert.equal(river.building, "Building 19W");
});
