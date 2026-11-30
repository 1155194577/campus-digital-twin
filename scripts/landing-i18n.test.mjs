import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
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
