import { toBraille } from "./braille.ts";

export const BRAILLE_BLANK = "⠀";

const INITIAL_CELLS: Record<string, string> = {
  b: "⠏", p: "⠯", m: "⠍", f: "⠋",
  d: "⠞", t: "⠾", n: "⠝", l: "⠇",
  g: "⠅", k: "⠗", ng: "⠛", h: "⠓",
  gw: "⠟", kw: "⠻", w: "⠺",
  z: "⠉", c: "⠭", s: "⠎", j: "⠚",
};

const RIME_CELLS: Record<string, string> = {
  aa: "⠃", aai: "⠬", aau: "⠌", aam: "⠜", aan: "⠘", aang: "⠉", aap: "⠏", aat: "⠞", aak: "⠅",
  ai: "⠩", au: "⠡", am: "⠸", an: "⠫", ang: "⠛", ap: "⠢", at: "⠔", ak: "⠨",
  e: "⠑", ei: "⠓", eng: "⠶", ek: "⠺",
  i: "⠊", iu: "⠝", im: "⠖", in: "⠲", ing: "⠴", ip: "⠯", it: "⠾", ik: "⠗",
  o: "⠕", oi: "⠣", ou: "⠧", on: "⠝", ong: "⠰", ot: "⠋", ok: "⠻",
  u: "⠥", ui: "⠳", un: "⠮", ung: "⠦", ut: "⠵", uk: "⠟",
  oe: "⠱", eoi: "⠚", eon: "⠎", oeng: "⠒", eot: "⠭", oek: "⠪",
  yu: "⠹", yun: "⠆", yut: "⠷",
};

const SIBILANT_I = "⠙";

const TONE_CELLS: Record<number, string> = { 1: "", 2: "⠁", 3: "⠈", 4: "⠄", 5: "⠠", 6: "⠂", 7: "", 8: "⠈", 9: "⠄" };
const CHECKED_TONE_CELLS: Record<number, string> = { 1: "", 3: "⠈", 6: "⠄", 7: "", 8: "⠈", 9: "⠄" };

const J_DROPPED_FINALS = new Set(["i", "iu", "im", "in", "yu", "yun", "yut"]);
const W_DROPPED_FINALS = new Set(["u", "ui", "un", "ut"]);

const PUNCTUATION_CELLS: Record<string, string> = {
  "，": "⠤", "、": "⠘", "。": "⠿⠀", "？": "⠦⠀", "！": "⠮⠀",
  "：": "⠒⠀", "；": "⠢⠀", "…": "⠄⠄⠄", "—": "⠤⠤", "－": "⠤", "–": "⠤",
  "「": "⠀⠦", "」": "⠴⠀", "『": "⠀⠠⠦", "』": "⠴⠄⠀",
  "《": "⠀⠣", "》": "⠜⠀", "〈": "⠀⠠⠣", "〉": "⠜⠄⠀",
  "（": "⠀⠶", "）": "⠶⠀", "・": "⠡", "·": "⠡",
};

const INITIALS = ["ng", "gw", "kw", "b", "p", "m", "f", "d", "t", "n", "l", "g", "k", "h", "w", "z", "c", "s", "j"];

export interface JyutpingSyllable {
  initial: string;
  final: string;
  tone: number;
}

export function parseJyutping(syllable: string): JyutpingSyllable | null {
  const match = /^([a-z]+?)([1-9])?$/.exec(syllable.trim().toLowerCase());
  if (!match) return null;
  const tone = match[2] ? Number(match[2]) : 1;
  let initial = "";
  let final = match[1];
  for (const candidate of INITIALS) {
    if (final.startsWith(candidate)) {
      initial = candidate;
      final = final.slice(candidate.length);
      break;
    }
  }
  if (final === "") {
    return initial === "m" || initial === "ng" ? { initial, final, tone } : null;
  }
  if (RIME_CELLS[final] === undefined) return null;
  return { initial, final, tone };
}

export function syllableCells(syllable: JyutpingSyllable): string {
  const { initial, final, tone } = syllable;
  const checked = /[ptk]$/.test(final);
  const toneCell = checked ? CHECKED_TONE_CELLS[tone] ?? "" : TONE_CELLS[tone] ?? "";
  if (final === "") {
    return padSingle(INITIAL_CELLS[initial] + toneCell);
  }
  const dropJ = initial === "j" && J_DROPPED_FINALS.has(final);
  const dropW = initial === "w" && W_DROPPED_FINALS.has(final);
  const initialCell = initial && !dropJ && !dropW ? INITIAL_CELLS[initial] : "";
  const rimeCell = (initial === "z" || initial === "c" || initial === "s") && final === "i"
    ? SIBILANT_I
    : RIME_CELLS[final];
  return padSingle(initialCell + rimeCell + toneCell);
}

const padSingle = (cells: string) => (Array.from(cells).length === 1 ? cells + BRAILLE_BLANK : cells);

export function jyutpingToBraille(syllable: string): string | null {
  const parsed = parseJyutping(syllable);
  return parsed ? syllableCells(parsed) : null;
}

const isCJK = (char: string) => {
  const code = char.codePointAt(0) ?? 0;
  return (code >= 0x3400 && code <= 0x4dbf) ||
    (code >= 0x4e00 && code <= 0x9fff) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0x20000 && code <= 0x323af);
};

export interface BrailleSegment {
  kind: "syllable" | "latin" | "newline";
  cells: string;
  char: string;
  jyutping?: string;
}

export interface TranslationResult {
  braille: string;
  segments: BrailleSegment[];
  unknown: string[];
}

export type JyutpingLookup = (char: string) => string | null;

export function translateToCantoneseBraille(text: string, lookup: JyutpingLookup): TranslationResult {
  const segments: BrailleSegment[] = [];
  const unknown: string[] = [];
  let latin = "";
  let braille = "";

  const flushLatin = () => {
    if (!latin) return;
    const cells = toBraille(latin);
    segments.push({ kind: "latin", cells, char: latin });
    braille += cells;
    latin = "";
  };

  for (const char of Array.from(text)) {
    if (isCJK(char)) {
      flushLatin();
      const reading = lookup(char);
      const cells = reading ? jyutpingToBraille(reading) : null;
      if (!cells) {
        unknown.push(char);
        continue;
      }
      segments.push({ kind: "syllable", cells, char, jyutping: reading! });
      braille += cells;
    } else if (char === "\n" || char === "\r") {
      flushLatin();
      segments.push({ kind: "newline", cells: "\n", char });
      braille += "\n";
    } else if (char === " ") {
      flushLatin();
      segments.push({ kind: "latin", cells: " ", char });
      braille += " ";
    } else if (PUNCTUATION_CELLS[char]) {
      flushLatin();
      segments.push({ kind: "latin", cells: PUNCTUATION_CELLS[char], char });
      braille += PUNCTUATION_CELLS[char];
    } else if (/[A-Za-z0-9',.\-]/.test(char)) {
      latin += char;
    } else {
      flushLatin();
    }
  }
  flushLatin();
  return { braille, segments, unknown };
}

const BRAILLE_ASCII = " A1B'K2L@CIF/MSP\"E3H9O6R^DJG>NTQ,*5<-U8V.%[$+X!&;:4\\0Z7(_?W]#Y)=";

export function brailleToAscii(braille: string): string {
  let out = "";
  for (const char of Array.from(braille)) {
    const dots = char.codePointAt(0)! - 0x2800;
    out += dots >= 0 && dots < 64 ? BRAILLE_ASCII[dots] : char;
  }
  return out;
}
