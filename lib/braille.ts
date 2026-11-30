const LETTER_DOTS: Record<string, number> = {
  a: 0b000001, b: 0b000011, c: 0b001001, d: 0b011001, e: 0b010001,
  f: 0b001011, g: 0b011011, h: 0b010011, i: 0b001010, j: 0b011010,
  k: 0b000101, l: 0b000111, m: 0b001101, n: 0b011101, o: 0b010101,
  p: 0b001111, q: 0b011111, r: 0b010111, s: 0b001110, t: 0b011110,
  u: 0b100101, v: 0b100111, w: 0b111010, x: 0b101101, y: 0b111101, z: 0b110101,
};
const DIGIT_DOTS: Record<string, number> = {
  "1": LETTER_DOTS.a, "2": LETTER_DOTS.b, "3": LETTER_DOTS.c, "4": LETTER_DOTS.d,
  "5": LETTER_DOTS.e, "6": LETTER_DOTS.f, "7": LETTER_DOTS.g, "8": LETTER_DOTS.h,
  "9": LETTER_DOTS.i, "0": LETTER_DOTS.j,
};
const PUNCTUATION_DOTS: Record<string, number> = {
  "'": 0b000100, "’": 0b000100, ",": 0b000010, ".": 0b110010, "-": 0b100100,
};
const CAPITAL = 0b100000;
const NUMBER = 0b111100;
const GRADE_ONE = 0b110000;

const encode = (dots: number) => String.fromCharCode(0x2800 + dots);

export function toBraille(input: string): string {
  let out = "";
  let inNumber = false;
  for (let i = 0; i < input.length; i++) {
    const raw = input[i];
    const lower = raw.toLowerCase();
    if (/[a-z]/.test(lower)) {
      if (inNumber && /[a-j]/.test(raw)) out += encode(GRADE_ONE);
      inNumber = false;
      out += `${raw !== lower ? encode(CAPITAL) : ""}${encode(LETTER_DOTS[lower])}`;
    } else if (/[0-9]/.test(raw)) {
      if (!inNumber) {
        out += encode(NUMBER);
        inNumber = true;
      }
      out += encode(DIGIT_DOTS[raw]);
    } else {
      inNumber = inNumber && (raw === "." || raw === ",") && /[0-9]/.test(input[i + 1] ?? "");
      out += raw === " " ? " " : PUNCTUATION_DOTS[raw] ? encode(PUNCTUATION_DOTS[raw]) : "";
    }
  }
  return out;
}
