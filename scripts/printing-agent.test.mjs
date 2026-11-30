import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { replyFor } from "../lib/printing-agent.ts";

const root = new URL("..", import.meta.url);
const en = JSON.parse(readFileSync(new URL("app/i18n/en.json", root), "utf8"));
const zh = JSON.parse(readFileSync(new URL("app/i18n/zh.json", root), "utf8"));
const landing = readFileSync(new URL("components/landing.tsx", root), "utf8");
const page = readFileSync(new URL("app/printing-agent/page.tsx", root), "utf8");

test("the landing hero links to the printing agent in both languages", () => {
  for (const [dict, name] of [[en, "en"], [zh, "zh"]]) {
    assert.ok(dict.hero.printingAgent.trim().length > 0, `${name}: printingAgent label is empty`);
  }
  assert.ok(landing.includes('href="/printing-agent"'), "landing.tsx must link the printing agent");
});

test("the printing agent page is a chat box with scripted preview replies", () => {
  assert.match(page, /aria-live="polite"/);
  assert.match(page, /className="pa-transcript"[^>]+tabIndex=\{0\}[^>]+role="log"[^>]+aria-label="Conversation"/);
  assert.match(page, /aria-label="Message the printing agent"/);
  assert.match(replyFor("What can the K1C print?"), /220 × 220 × 250 mm/, "K1C build volume must be stated");
  assert.match(page, /preview/i, "the page must be labeled as a preview");
  for (const prompt of ["Print New Asia College", "Print the area around University Station", "What can the K1C print?"]) {
    assert.ok(page.includes(prompt), `missing quick prompt: ${prompt}`);
  }
});

test("printer mentions include the build volume without hiding the requested campus area", () => {
  for (const [prompt, area] of [
    ["Print New Asia College on the K1C", /^New Asia College noted/],
    ["Print University Station on the library printer", /^University Station area noted/],
  ]) {
    const reply = replyFor(prompt);
    assert.match(reply, area);
    assert.match(reply, /220 × 220 × 250 mm/);
  }
});

test("scripted campus replies name the requested area, not unrelated colleges or stations", () => {
  for (const prompt of ["Print New Asia College", "新亞書院"]) {
    assert.match(replyFor(prompt), /^New Asia College noted/);
  }
  for (const prompt of ["Print the area around University Station", "大學站"]) {
    assert.match(replyFor(prompt), /^University Station area noted/);
  }
  for (const prompt of ["Print Shaw College", "逸夫書院", "Print Tai Po Market Station"]) {
    const reply = replyFor(prompt);
    assert.ok(reply.startsWith(`Got it: "${prompt}".`));
    assert.match(reply, /does not prepare a file or send a print job/);
  }
});
