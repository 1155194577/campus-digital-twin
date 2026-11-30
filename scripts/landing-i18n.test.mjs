import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { inflateSync } from "node:zlib";
import { applyLandingLanguage, getLandingLanguage } from "../lib/landing-language.ts";

const i18nDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "app", "i18n");
const en = JSON.parse(readFileSync(path.join(i18nDir, "en.json"), "utf8"));
const zh = JSON.parse(readFileSync(path.join(i18nDir, "zh.json"), "utf8"));

function leaves(value, prefix = "", out = []) {
  if (Array.isArray(value)) {
    value.forEach((child, index) => leaves(child, `${prefix}[${index}]`, out));
  } else if (value !== null && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) {
      leaves(child, prefix ? `${prefix}.${key}` : key, out);
    }
  } else {
    out.push([prefix, value]);
  }
  return out;
}

function fontCmap(woff) {
  for (let i = 0; i < woff.readUInt16BE(12); i++) {
    const entry = 44 + 20 * i;
    if (woff.toString("ascii", entry, entry + 4) !== "cmap") continue;
    const offset = woff.readUInt32BE(entry + 4);
    const size = woff.readUInt32BE(entry + 8);
    const data = woff.subarray(offset, offset + size);
    return size < woff.readUInt32BE(entry + 12) ? inflateSync(data) : data;
  }
  throw new Error("Font is missing its cmap table");
}

function hasGlyph(cmap, codepoint) {
  for (let i = 0; i < cmap.readUInt16BE(2); i++) {
    const table = cmap.subarray(cmap.readUInt32BE(8 + 8 * i));
    const format = table.readUInt16BE(0);
    if (format === 4 && codepoint <= 0xffff) {
      const count = table.readUInt16BE(6) / 2;
      for (let j = 0; j < count; j++) {
        const end = table.readUInt16BE(14 + 2 * j);
        const start = table.readUInt16BE(16 + 2 * (count + j));
        if (codepoint < start || codepoint > end) continue;
        const delta = table.readUInt16BE(16 + 2 * (2 * count + j));
        const range = 16 + 2 * (3 * count + j);
        const offset = table.readUInt16BE(range);
        const glyph = offset ? table.readUInt16BE(range + offset + 2 * (codepoint - start)) : codepoint;
        if ((!offset || glyph !== 0) && ((glyph + delta) & 0xffff) !== 0) return true;
      }
    } else if (format === 12) {
      for (let j = 0; j < table.readUInt32BE(12); j++) {
        const group = 16 + 12 * j;
        const start = table.readUInt32BE(group);
        if (start <= codepoint && codepoint <= table.readUInt32BE(group + 4) &&
          table.readUInt32BE(group + 8) + codepoint - start !== 0) return true;
      }
    }
  }
  return false;
}

test("the bundled font covers Chinese landing translations and the language toggle", () => {
  const cmap = fontCmap(readFileSync(new URL("../public/fonts/na-print-chinese.woff", import.meta.url)));
  const chars = new Set([en.langSwitch.to, ...leaves(zh).map(([, value]) => value)].join(""));
  const missing = [...chars].filter(char => char.codePointAt(0) > 127 && !hasGlyph(cmap, char.codePointAt(0)));
  assert.deepEqual(missing, [], `Missing Chinese landing glyphs: ${missing.join("")}`);
});

test("the bundled font covers Chinese traffic camera names", () => {
  const cmap = fontCmap(readFileSync(new URL("../public/fonts/na-print-chinese.woff", import.meta.url)));
  const { cameras } = JSON.parse(readFileSync(new URL("../public/data/td-cctv.json", import.meta.url), "utf8"));
  const chars = new Set(cameras.map(camera => camera.localName ?? "").join(""));
  const missing = [...chars].filter(char => char.codePointAt(0) > 127 && !hasGlyph(cmap, char.codePointAt(0)));
  assert.deepEqual(missing, [], `Missing Chinese traffic camera glyphs: ${missing.join("")}`);
});

test("en and zh dictionaries share the same key structure", () => {
  assert.deepEqual(
    leaves(en).map(([key]) => key),
    leaves(zh).map(([key]) => key),
  );
});

test("every translation leaf is a non-empty string or a goal number", () => {
  for (const [dict, name] of [[en, "en"], [zh, "zh"]]) {
    for (const [key, value] of leaves(dict)) {
      if (typeof value === "number") {
        assert.ok(Number.isInteger(value) && value > 0, `${name}: ${key}`);
        continue;
      }
      assert.equal(typeof value, "string", `${name}: ${key}`);
      assert.ok(value.trim().length > 0, `${name}: ${key} is empty`);
    }
  }
});

test("zh translations differ from english for sample keys", () => {
  for (const key of ["hero.title", "nav.capabilities", "capabilities.items[0].title", "sustainability.items[0].title"]) {
    const [, enValue] = leaves(en).find(([path]) => path === key);
    const [, zhValue] = leaves(zh).find(([path]) => path === key);
    assert.notEqual(enValue, zhValue, key);
  }
});

test("language switch offers the other language in both dictionaries", () => {
  assert.equal(en.langSwitch.to, "中文");
  assert.equal(zh.langSwitch.to, "EN");
  assert.ok(en.langSwitch.aria.trim().length > 0);
  assert.ok(zh.langSwitch.aria.trim().length > 0);
});

test("linked segments keep their hrefs in both languages", () => {
  const enLink = en.work.items[0].description.find(segment => segment.link)?.link;
  const zhLink = zh.work.items[0].description.find(segment => segment.link)?.link;
  assert.equal(enLink.href, zhLink.href);
  assert.equal(en.sustainability.introLink.href, zh.sustainability.introLink.href);
  assert.equal(en.sustainability.noteLink.href, zh.sustainability.noteLink.href);
});

test("a valid stored landing language takes precedence over browser detection", () => {
  const localStorage = {
    getItem: key => key === "landing-lang" ? "en" : null,
    setItem: () => {},
  };
  assert.equal(getLandingLanguage({ localStorage, navigator: { language: "zh-HK" } }), "en");
});

test("landing uses the browser language when access to localStorage is blocked", () => {
  const browser = {
    get localStorage() { throw new DOMException("Storage blocked", "SecurityError"); },
    navigator: { language: "zh-HK" },
  };
  assert.equal(getLandingLanguage(browser), "zh");
  browser.navigator.language = "es-MX";
  assert.equal(getLandingLanguage(browser), "en");
});

test("landing restores the prior document language even when persistence fails", () => {
  const root = { lang: "fr" };
  const localStorage = {
    getItem: () => null,
    setItem: () => { throw new DOMException("Storage blocked", "SecurityError"); },
  };
  const restore = applyLandingLanguage(root, { localStorage }, "zh");
  assert.equal(root.lang, "zh-Hant");
  restore();
  assert.equal(root.lang, "fr");
});
