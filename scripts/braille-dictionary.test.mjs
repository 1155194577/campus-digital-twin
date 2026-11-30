import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { buildDictionary, transcribe } from "./build_braille_dictionary.mjs";

const dictionary = JSON.parse(readFileSync(new URL("../public/data/braille-dictionary.json", import.meta.url), "utf8"));
const campus = JSON.parse(readFileSync(new URL("../public/data/cuhk.json", import.meta.url), "utf8"));

test("every entry is a complete English-Chinese-braille mapping", () => {
  assert.equal(dictionary.entries.length, dictionary.audit.entryCount);
  const ids = new Set(dictionary.entries.map(entry => entry.id));
  assert.equal(ids.size, dictionary.entries.length);
  for (const entry of dictionary.entries) {
    assert.ok(entry.en.length > 0, `${entry.id}: empty en`);
    assert.ok(entry.zh.length > 0, `${entry.id}: empty zh`);
    assert.ok(entry.braille.length > 0, `${entry.id}: empty braille`);
    assert.equal(entry.braille, transcribe(entry.en), `${entry.id}: braille does not match the en field`);
    assert.ok(typeof entry.source === "string" && entry.source.length > 0, `${entry.id}: missing source`);
  }
});

test("the committed file is reproducible from the generator (auditable)", () => {
  const derived = buildDictionary(campus);
  assert.equal(derived.entries.length, dictionary.entries.length);
  assert.deepEqual(derived.entries, dictionary.entries);
  assert.deepEqual(derived.system, dictionary.system);
  assert.deepEqual(derived.audit, dictionary.audit);
  assert.equal(derived.id, dictionary.id);
});

test("braille transcription follows the documented UEB rules", () => {
  assert.match(dictionary.system.code, /^UEB/);
  const capital = transcribe("N");
  assert.equal([...capital].length, 2);
  assert.equal([...capital][0], "⠠");
  assert.match(transcribe("Exit 2"), /⠼⠃$/);
  assert.equal(dictionary.entries.find(entry => entry.en === "Ch'ien Mu Library").braille, "⠠⠉⠓⠄⠊⠑⠝ ⠠⠍⠥ ⠠⠇⠊⠃⠗⠁⠗⠽");
  assert.equal(transcribe("abcdefghijklmnopqrstuvwxyz"), "⠁⠃⠉⠙⠑⠋⠛⠓⠊⠚⠅⠇⠍⠝⠕⠏⠟⠗⠎⠞⠥⠧⠺⠭⠽⠵");
  assert.equal(transcribe("Moving walkway"), "⠠⠍⠕⠧⠊⠝⠛ ⠺⠁⠇⠅⠺⠁⠽");
  assert.equal(transcribe("0123456789"), "⠼⠚⠁⠃⠉⠙⠑⠋⠛⠓⠊");
  assert.equal(transcribe("1,234.5-6a"), "⠼⠁⠂⠃⠉⠙⠲⠑⠤⠼⠋⠰⠁");
  assert.equal(transcribe(".5"), "⠼⠲⠑");
  assert.throws(() => transcribe("Lift?"), /Unsupported character/);
});

test("the New Asia College buildings are mapped with snapshot-backed Chinese names", () => {
  const buildings = dictionary.entries.filter(entry => entry.category === "building");
  assert.equal(buildings.length, 11);
  assert.equal(dictionary.audit.unnamedBuildings, 3);
  const byId = Object.fromEntries(buildings.map(entry => [entry.id, entry]));
  const chienMu = byId["building/chien-mu-library"];
  assert.equal(chienMu.zh, "錢穆圖書館");
  assert.equal(chienMu.facility, "Library");
  assert.equal(chienMu.osmId, campus.features.find(f => f.name === "Ch'ien Mu Library").id);
  const hostels = buildings.filter(entry => entry.facility === "Student hostel");
  assert.equal(hostels.length, 5);
  assert.equal(byId["building/friendship-lodge"].facility, "Staff quarters");
});

test("the shared vocabulary covers facilities, devices and map terms", () => {
  for (const [category, en, zh] of [
    ["place", "New Asia College", "新亞書院"],
    ["facility", "Student hostel", "宿舍"],
    ["device", "Lift", "升降機"],
    ["device", "Escalator", "扶手電梯"],
    ["device", "Accessible toilet", "暢通無阻洗手間"],
    ["device", "Bus stop", "巴士站"],
    ["term", "North", "北"],
  ]) {
    const entry = dictionary.entries.find(candidate => candidate.en === en);
    assert.ok(entry, `missing ${en}`);
    assert.equal(entry.category, category);
    assert.equal(entry.zh, zh);
  }
});
