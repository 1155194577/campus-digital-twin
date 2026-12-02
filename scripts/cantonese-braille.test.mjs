import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { brailleToAscii, jyutpingToBraille, parseJyutping, syllableCells, translateToCantoneseBraille } from "../lib/cantonese-braille.ts";

const root = new URL("..", import.meta.url);
const dictionary = JSON.parse(readFileSync(new URL("public/data/cantonese-jyutping.json", root), "utf8"));

test("reference syllables from the Cantonese Braille sources", () => {
  assert.equal(jyutpingToBraille("hok6"), "⠓⠻⠄");
  assert.equal(jyutpingToBraille("pun4"), "⠯⠮⠄");
  assert.equal(jyutpingToBraille("soeng5"), "⠎⠒⠠");
  assert.equal(jyutpingToBraille("lok6"), "⠇⠻⠄");
  assert.equal(jyutpingToBraille("luk6"), "⠇⠟⠄");
  assert.equal(jyutpingToBraille("gwong2"), "⠟⠰⠁");
  assert.equal(jyutpingToBraille("dung1"), "⠞⠦");
  assert.equal(jyutpingToBraille("waa2"), "⠺⠃⠁");
  assert.equal(jyutpingToBraille("nei5"), "⠝⠓⠠");
  assert.equal(jyutpingToBraille("hou2"), "⠓⠧⠁");
});

test("the canto.hk machine-code example round-trips through Braille ASCII", () => {
  assert.equal(brailleToAscii("⠓⠻⠄"), "H]'");
});

test("Braille ASCII matches all 64 cells in liblouis en-us-brf.dis", () => {
  const fixtures = [
    " A1B'K2L", "@CIF/MSP", '\"E3H9O6R', "^DJG>NTQ",
    ",*5<-U8V", ".%[$+X!&", ";:4\\0Z7(", "_?W]#Y)=",
  ];
  const cells = Array.from({ length: 64 }, (_, dots) => String.fromCodePoint(0x2800 + dots)).join("");
  assert.equal(brailleToAscii(cells), fixtures.join(""));
  assert.equal(brailleToAscii("⠓⠻⠄\n⠽⠀"), "H]'\nY ");
});

test("checked syllables rewrite tones 1, 3, 6 to 7, 8, 9", () => {
  assert.equal(jyutpingToBraille("hok1"), "⠓⠻");
  assert.equal(jyutpingToBraille("hok3"), "⠓⠻⠐");
  assert.equal(jyutpingToBraille("hok6"), "⠓⠻⠄");
  assert.equal(jyutpingToBraille("hok8"), "⠓⠻⠐");
  assert.equal(jyutpingToBraille("hok9"), "⠓⠻⠄");
  assert.equal(jyutpingToBraille("baat3"), "⠏⠞⠐");
  assert.equal(jyutpingToBraille("hou3"), "⠓⠧⠈");
  assert.equal(jyutpingToBraille("hou6"), "⠓⠧⠂");
});

test("j- and w- are dropped only before the documented rimes", () => {
  assert.equal(jyutpingToBraille("ji5"), "⠊⠠");
  assert.equal(jyutpingToBraille("jim4"), "⠖⠄");
  assert.equal(jyutpingToBraille("jyu4"), "⠹⠄");
  assert.equal(jyutpingToBraille("yut6"), "⠷⠄");
  assert.equal(jyutpingToBraille("jat1"), "⠚⠔");
  assert.equal(jyutpingToBraille("jik6"), "⠚⠗⠄");
  assert.equal(jyutpingToBraille("jing1"), "⠚⠴");
  assert.equal(jyutpingToBraille("wu1"), "⠥⠀");
  assert.equal(jyutpingToBraille("wun2"), "⠮⠁");
  assert.equal(jyutpingToBraille("wan1"), "⠺⠫");
  assert.equal(jyutpingToBraille("waa2"), "⠺⠃⠁");
});

test("i uses the current rime cell after sibilants, and iu differs from on", () => {
  assert.equal(jyutpingToBraille("si1"), "⠎⠊");
  assert.equal(jyutpingToBraille("zi6"), "⠉⠊⠂");
  assert.equal(jyutpingToBraille("ci3"), "⠭⠊⠈");
  assert.equal(jyutpingToBraille("ji5"), "⠊⠠");
  assert.equal(jyutpingToBraille("siu1"), "⠎⠽");
  assert.equal(jyutpingToBraille("jiu4"), "⠽⠄");
  assert.equal(jyutpingToBraille("on1"), "⠝⠀");
});

test("syllabic nasals and the two-cell minimum", () => {
  assert.equal(jyutpingToBraille("m4"), "⠍⠄");
  assert.equal(jyutpingToBraille("ng5"), "⠛⠠");
  assert.equal(Array.from(jyutpingToBraille("wu1")).length, 2);
  assert.equal(jyutpingToBraille("wu1").slice(1), "⠀");
});

test("jyutping parser rejects non-syllables", () => {
  assert.equal(parseJyutping(""), null);
  assert.equal(parseJyutping("n7"), null);
  assert.equal(parseJyutping("xyz9"), null);
  assert.equal(parseJyutping("hok0"), null);
  assert.deepEqual(parseJyutping("hok6"), { initial: "h", final: "ok", tone: 6 });
});

test("text translation mixes Chinese, Latin and punctuation without spaces", () => {
  const result = translateToCantoneseBraille("你好。", char => ({ 你: "nei5", 好: "hou2" }[char] ?? null));
  assert.equal(result.braille, "⠝⠓⠠⠓⠧⠁⠿⠀");
  assert.deepEqual(result.unknown, []);
  const mixed = translateToCantoneseBraille("Exit 2 出口", char => ({ 出: "ceot1", 口: "hau2" }[char] ?? null));
  assert.equal(mixed.braille, "⠠⠑⠭⠊⠞ ⠼⠃ ⠭⠭⠓⠡⠁");
});

test("unknown characters are reported, not silently dropped from the audit", () => {
  const result = translateToCantoneseBraille("你好", () => null);
  assert.equal(result.braille, "⠿⠿⠿⠿");
  assert.deepEqual(result.unknown, ["你", "好"]);
  const symbols = translateToCantoneseBraille("A🙂Ｂ", () => null);
  assert.equal(symbols.braille, "⠠⠁⠿⠿⠠⠃");
  assert.equal(brailleToAscii(symbols.braille), ",A==,B");
  assert.deepEqual(symbols.unknown, ["🙂"]);
});

test("fullwidth Latin letters, digits and percent translate without changing Chinese punctuation", () => {
  const translate = text => translateToCantoneseBraille(text, char => dictionary.readings[char] ?? null);
  const offer = translate("優惠１０％");
  assert.equal(offer.braille, translate("優惠10%").braille);
  assert.equal(offer.braille.slice(-5), "⠼⠁⠚⠒⠏");
  assert.deepEqual(offer.unknown, []);
  assert.equal(translate("Ａｂ　３款").braille, translate("Ab 3款").braille);
  assert.equal(translate("！!").braille, "⠮⠀⠖");
});

test("a braille blank separates a touching number and Cantonese syllable", () => {
  const translate = text => translateToCantoneseBraille(text, char => dictionary.readings[char] ?? null);
  const three = translate("3款甜品");
  const thirtySix = translate("36碗甜品");
  assert.equal(three.braille.slice(0, 5), "⠼⠉⠀⠋⠮");
  assert.equal(thirtySix.braille.slice(0, 5), "⠼⠉⠋⠀⠮");
  assert.notEqual(brailleToAscii(three.braille), brailleToAscii(thirtySix.braille));
  assert.equal(translate("3.5款").braille, "⠼⠉⠲⠑⠀⠋⠮⠁");
  assert.equal(translate("3 款").braille, "⠼⠉ ⠋⠮⠁");
  assert.equal(translate("3a").braille, "⠼⠉⠰⠁");
});

test("mixed punctuation and line endings are preserved in the export", () => {
  const result = translateToCantoneseBraille("學 (OK!): can’t?\r\n學；\r學", char => char === "學" ? "hok6" : null);
  assert.equal(result.braille, "⠓⠻⠄ ⠐⠣⠠⠕⠠⠅⠖⠐⠜⠒ ⠉⠁⠝⠄⠞⠦\n⠓⠻⠄⠢⠀\n⠓⠻⠄");
  assert.equal(result.segments.filter(segment => segment.kind === "newline").length, 2);
});

test("ideographic zero is read as Cantonese rather than an Arabic digit", () => {
  const result = translateToCantoneseBraille("二〇二六", char => dictionary.readings[char] ?? null);
  assert.equal(dictionary.readings["〇"], "ling4");
  assert.deepEqual(result.segments.map(segment => segment.jyutping), ["ji6", "ling4", "ji6", "luk6"]);
  assert.equal(result.segments[1].cells, "⠇⠴⠄");
  assert.deepEqual(result.unknown, []);
});

test("the committed dictionary is complete and parseable", () => {
  assert.equal(dictionary.meta.count, Object.keys(dictionary.readings).length);
  assert.ok(dictionary.meta.count > 25000, `expected a full snapshot, got ${dictionary.meta.count}`);
  assert.equal(dictionary.readings["學"], "hok6");
  assert.equal(dictionary.readings["学"], "hok6");
  assert.equal(dictionary.readings["廣"], "gwong2");
  assert.equal(dictionary.readings["嘢"], "je5");
  const isCJK = char => {
    const code = char.codePointAt(0);
    return Array.from(char).length === 1 && (
      code === 0x3007 ||
      (code >= 0x3400 && code <= 0x4dbf) ||
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0x20000 && code <= 0x323af));
  };
  for (const [char, reading] of Object.entries(dictionary.readings)) {
    assert.ok(isCJK(char), `unexpected key ${char}`);
    const syllable = parseJyutping(reading);
    assert.ok(syllable, `unparseable reading ${char} ${reading}`);
    const cells = syllableCells(syllable);
    assert.ok(Array.from(cells).length >= 2, `${char} ${reading} produced fewer than two cells: ${cells}`);
    assert.ok(!cells.includes("undefined"), `${char} ${reading} produced an invalid cell: ${cells}`);
  }
});

test("the page wires the dictionary, both exports and the reference", () => {
  const page = readFileSync(new URL("app/braille/page.tsx", root), "utf8");
  assert.match(page, /fetch\("\/data\/cantonese-jyutping\.json"\)/);
  assert.match(page, /cantonese-braille\.txt/);
  assert.match(page, /cantonese-braille\.brf/);
  assert.match(page, /brailleToAscii/);
  assert.match(page, /https:\/\/canto\.hk\/2025\/08\/making-cantonese-braille-font\//);
  const styles = readFileSync(new URL("app/globals.css", root), "utf8");
  assert.match(styles, /\.braille-text/);
});
