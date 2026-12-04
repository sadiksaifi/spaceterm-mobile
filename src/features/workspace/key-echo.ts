/**
 * What the keys sent, as `cat -v` shows a terminal's input: text as typed, a control byte in caret
 * notation (Control-C as `^C`, Escape as `^[`), and Delete as `^?`. It stands in for the terminal
 * until a Pane screen has one, so the keys can be tried; it goes when the terminal comes.
 */
export function echoText(bytes: readonly number[]): string {
  let out = "";
  let i = 0;
  while (i < bytes.length) {
    const byte = bytes[i] ?? 0;
    if (byte < 0x20) {
      out += `^${String.fromCharCode(byte + 0x40)}`;
      i += 1;
    } else if (byte === 0x7f) {
      out += "^?";
      i += 1;
    } else if (byte < 0x80) {
      out += String.fromCharCode(byte);
      i += 1;
    } else {
      const [char, length] = utf8At(bytes, i);
      out += char;
      i += length;
    }
  }
  return out;
}

/** The character a UTF-8 sequence starting at `at` encodes, and its length; U+FFFD if broken. */
function utf8At(bytes: readonly number[], at: number): [string, number] {
  const lead = bytes[at] ?? 0;
  const length = lead >= 0xf0 ? 4 : lead >= 0xe0 ? 3 : lead >= 0xc0 ? 2 : 1;
  let point = length === 1 ? 0 : lead & (0xff >> (length + 1));
  for (let k = 1; k < length; k++) {
    const next = bytes[at + k];
    if (next === undefined || (next & 0xc0) !== 0x80) return ["�", k];
    point = (point << 6) | (next & 0x3f);
  }
  return length === 1 ? ["�", 1] : [String.fromCodePoint(point), length];
}

/** The echo keeps this many characters, the latest. */
const KEPT = 160;

/** `echo` with what one key sent added to its end. */
export function echoed(echo: string, bytes: readonly number[]): string {
  // Counted in code points, so a cut never splits a character's surrogate pair.
  const next = Array.from(echo + echoText(bytes));
  return (next.length > KEPT ? next.slice(next.length - KEPT) : next).join("");
}
