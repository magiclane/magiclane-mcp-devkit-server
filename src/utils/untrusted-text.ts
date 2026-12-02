/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Text that other people wrote, on its way to the model.
 *
 * Style, template, project and API key names, descriptions and tags, the offline maps catalog
 * and the reference pages come from the portal and the website, where anyone with access to the
 * account (or to the site) can write them. They reach the model as tool output. The server
 * instructions tell the model to treat them as data; this module removes the characters that
 * hide what such a text says: control characters, which can fake a line break or a new message
 * in a terminal or a log, the Unicode bidirectional controls, which make a text read
 * differently from the way it is stored, and the characters that are not displayed at all: the
 * tag characters, which spell out text a model reads and a person does not see, the zero-width
 * space and its kin, and variation selectors that select nothing. A line or paragraph separator
 * becomes a line break, so the words around it stay apart.
 *
 * Line breaks and tabs stay, as does every printable character of every script, and what is
 * written with otherwise hidden characters: emoji sequences, the flags of England, Scotland and
 * Wales, and a variation selector after the character it belongs to. The style JSON
 * itself (`data`) and the JSON Patch fixes (`fix`) are left as they are: they are written back
 * to the portal, and a changed character would change the style. The instructions therefore say
 * that a style's contents are data too.
 */

/** Keys whose values are passed through unchanged, at any depth. */
const KEPT_AS_IS: ReadonlySet<string> = new Set(['data', 'fix']);

/**
 * Whether a character hides or reorders text, or is text a person does not see: C0 and C1
 * controls (but tab, line feed and carriage return), bidi controls, the Unicode tag characters
 * and the invisible characters that take no room.
 *
 * The zero-width joiner and non-joiner (U+200C, U+200D) stay: emoji sequences and the Persian
 * and Indic scripts are written with them, and they spell out nothing by themselves.
 */
function hidden(code: number): boolean {
  if (code < 0x20) return code !== 0x09 && code !== 0x0a && code !== 0x0d;
  if (code >= 0x7f && code <= 0x9f) return true;
  return (
    code === 0x061c || // Arabic letter mark
    code === 0x200e || // left-to-right mark
    code === 0x200f || // right-to-left mark
    (code >= 0x202a && code <= 0x202e) || // embeddings and overrides
    (code >= 0x2066 && code <= 0x2069) || // isolates
    (code >= 0xe0000 && code <= 0xe007f) || // tag characters: a copy of ASCII that is not displayed
    code === 0x00ad || // soft hyphen
    code === 0x180e || // Mongolian vowel separator
    code === 0x200b || // zero-width space
    (code >= 0x2060 && code <= 0x2064) || // word joiner and the invisible operators
    code === 0xfeff // zero-width no-break space (byte order mark)
  );
}

/** The line separator and the paragraph separator: a line break written as one character. */
function separator(code: number): boolean {
  return code === 0x2028 || code === 0x2029;
}

/**
 * Whether a character is a variation selector: it shows nothing itself and picks the form of
 * the character before it, as U+FE0F makes a symbol an emoji and the selectors of plane 14
 * pick the form of an ideograph in a name.
 */
function variationSelector(code: number): boolean {
  return (code >= 0xfe00 && code <= 0xfe0f) || (code >= 0xe0100 && code <= 0xe01ef);
}

// cspell:ignore gbeng gbsct gbwls
/** The black flag, which with the tag characters after it is the flag of a part of a country. */
const BLACK_FLAG = 0x1f3f4;

/**
 * The tag characters that follow a black flag in the three flags written that way: England,
 * Scotland and Wales (`gbeng`, `gbsct`, `gbwls`, then the cancel tag). Any other run of tag
 * characters is text nobody sees, after a flag too.
 */
const FLAG_TAGS: readonly string[] = ['gbeng', 'gbsct', 'gbwls'].map(
  (letters) =>
    Array.from(letters, (letter) => String.fromCodePoint(0xe0000 + (letter.codePointAt(0) as number))).join('') +
    String.fromCodePoint(0xe007f)
);

/**
 * The text without control characters (but tab and line breaks), bidirectional controls and
 * invisible characters.
 *
 * Three things written with such characters are kept or turned into what they mean:
 * - the flags of England, Scotland and Wales, a black flag and tag characters ({@link FLAG_TAGS});
 * - one variation selector after a character that is kept. A run of them, or one with nothing
 *   before it, selects nothing, and such runs can carry text nobody sees;
 * - a line or paragraph separator, which becomes a line break: removed, it would join the
 *   words on either side of it.
 *
 * @param text - Text written by someone other than the user
 * @returns The same text, with those characters removed
 */
export function withoutHiddenCharacters(text: string): string {
  let out = '';
  let changed = false;
  // Whether the last character kept can take a variation selector.
  let selectable = false;
  for (let at = 0; at < text.length;) {
    const code = text.codePointAt(at) as number;
    const ch = String.fromCodePoint(code);
    at += ch.length;
    const tags = code === BLACK_FLAG ? FLAG_TAGS.find((flag) => text.startsWith(flag, at)) : undefined;
    if (tags !== undefined) {
      out += ch + tags;
      at += tags.length;
      selectable = false;
    } else if (variationSelector(code)) {
      if (selectable) out += ch;
      else changed = true;
      selectable = false;
    } else if (separator(code)) {
      out += '\n';
      changed = true;
      selectable = false;
    } else if (hidden(code)) {
      changed = true;
    } else {
      out += ch;
      selectable = true;
    }
  }
  return changed ? out : text;
}

/**
 * A tool result with {@link withoutHiddenCharacters} applied to every string in it, keys
 * included, except under the keys `data` and `fix`, which are returned unchanged.
 *
 * @param value - A JSON-like value: what a tool returns
 * @returns A copy with the strings cleaned; the value itself is not changed
 */
export function cleanResult<T>(value: T): T {
  return clean(value) as T;
}

/** cleanResult for one value of any type. */
function clean(value: unknown): unknown {
  if (typeof value === 'string') return withoutHiddenCharacters(value);
  if (Array.isArray(value)) return value.map(clean);
  if (value === null || typeof value !== 'object') return value;
  const out: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value)) {
    out[withoutHiddenCharacters(key)] = KEPT_AS_IS.has(key) ? inner : clean(inner);
  }
  return out;
}

/** How many characters of a name written by someone else go into one of the server's own sentences. */
export const QUOTED_NAME_MAX = 60;

/**
 * The start of a text written by someone else, at most `max` characters, without hidden
 * characters, and ending in "…" when something was left out. Only the start of a long text is
 * looked at, and a character outside the basic plane is never cut in half: neither where the
 * start of the text ends, nor at the cut.
 *
 * @param text - The text
 * @param max - The most characters to keep
 */
export function cutShort(text: string, max: number = QUOTED_NAME_MAX): string {
  let head = text.slice(0, 4 * max);
  // The first half of a character whose second half is just past the part looked at.
  if (text.length > head.length && /[\uD800-\uDBFF]$/.test(head)) head = head.slice(0, -1);
  const start = Array.from(withoutHiddenCharacters(head));
  if (start.length <= max && text.length <= 4 * max) return start.join('');
  // Cleaned once more: the cut can fall inside a flag, and leave tag characters without it.
  return `${withoutHiddenCharacters(start.slice(0, max).join(''))}…`;
}

/**
 * A name written by someone else (a key or a comment in a style, a value where a known word
 * was expected), for one of the server's own sentences. Its author chose it, so it could read
 * as part of the sentence, or as an instruction, and be of any length: it is cut short
 * ({@link cutShort}) and put in JSON quotes, where a quote or a line break in it is escaped.
 *
 * @param name - The name
 * @param max - The most characters of it to quote
 */
export function quotedName(name: string, max: number = QUOTED_NAME_MAX): string {
  return JSON.stringify(cutShort(name, max));
}
