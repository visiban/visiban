/**
 * Exact decimal arithmetic on the number strings the app stores (#3016).
 *
 * Stored values are kept as typed (`1.50`, `+5`, `1e3`), so every sum, average
 * and rounding here parses them into a BigInt scaled by a power of ten and
 * never goes through a binary float: `0.1 + 0.2` is `0.3`, `1.005` at 2
 * places is `1.01`, and digits beyond 2^53 survive. The server does the same
 * with `Decimal`; `backend/boards/tests/fixtures/decimal_math_vectors.json`
 * pins the two together.
 */

/** A number as `units / 10^scale`. `scale` is never negative. */
export interface Exact {
  units: bigint;
  scale: number;
}

/** Exponents beyond this are refused rather than expanded into a huge BigInt. */
const EXPONENT_LIMIT = 400;
const PLAIN = /^([+-]?)(\d+\.?\d*|\.\d+)(?:e([+-]?\d+))?$/i;

/** Parse a stored number string, or null when it is not a finite decimal. */
export function parseExact(raw: string): Exact | null {
  const m = PLAIN.exec(raw.trim());
  if (!m) return null;
  const [intPart, fracPart = ""] = m[2].split(".");
  const exponent = m[3] === undefined ? 0 : Number(m[3]);
  if (!Number.isFinite(exponent) || Math.abs(exponent) > EXPONENT_LIMIT) return null;
  let units = BigInt(`${intPart}${fracPart}` || "0");
  let scale = fracPart.length - exponent;
  if (scale < 0) {
    units *= 10n ** BigInt(-scale);
    scale = 0;
  }
  return { units: m[1] === "-" ? -units : units, scale };
}

function rescale(a: Exact, scale: number): bigint {
  return a.units * 10n ** BigInt(scale - a.scale);
}

/** The power of ten of the leading digit: 1234.5 -> 3, 0.004 -> -3. Zero -> 0. */
function adjustedExponent(a: Exact): number {
  if (a.units === 0n) return 0;
  const digits = (a.units < 0n ? -a.units : a.units).toString().length;
  return digits - 1 - a.scale;
}

/**
 * `parseExact` for the client-side sums (swimlane roll-up, lane sort), with
 * only the guard the float code had: a value beyond the double range
 * (`Number.isFinite` was false, e.g. `1e400`) is skipped, so it never turns
 * into a 401-digit total. There is deliberately no server bound here: those
 * sums never touched the server, and values of 10^15 and above, including
 * every digit past 2^53, are summed exactly.
 */
export function parseFiniteExact(raw: string): Exact | null {
  const a = parseExact(raw);
  return a && adjustedExponent(a) < 309 ? a : null;
}

/**
 * `parseExact` plus the server's bounds (`parse_number` in
 * boards/services/computed_values.py): magnitude below 10^15, and no nonzero
 * value under 10^-30. Only for the computed-value preview, which must agree
 * with the server: out-of-range text counts as "no number" there, as the
 * server skips it.
 */
export function parseBoundedExact(raw: string): Exact | null {
  const a = parseExact(raw);
  if (!a) return null;
  if (a.units === 0n) return a;
  const adjusted = adjustedExponent(a);
  return adjusted >= -30 && adjusted < 15 ? a : null;
}

/** -1, 0 or 1 as `a` is less than, equal to or greater than `b`, exactly. */
export function compareExact(a: Exact, b: Exact): number {
  const scale = Math.max(a.scale, b.scale);
  const x = rescale(a, scale);
  const y = rescale(b, scale);
  return x < y ? -1 : x > y ? 1 : 0;
}

/** `-a`. */
export function negateExact(a: Exact): Exact {
  return { units: -a.units, scale: a.scale };
}

/** The exact sum, at the largest scale of any input. Null for no inputs. */
export function sumExact(values: Exact[]): Exact | null {
  if (values.length === 0) return null;
  const scale = Math.max(...values.map((v) => v.scale));
  return { units: values.reduce((acc, v) => acc + rescale(v, scale), 0n), scale };
}

/** Divide by a count, rounding half away from zero at `places`. */
export function divideExact(a: Exact, count: number, places: number): Exact {
  // a.units / (10^a.scale * count) at 10^places: units * 10^places / (10^scale * count)
  const num = a.units * 10n ** BigInt(Math.max(places - a.scale, 0));
  const den = BigInt(count) * 10n ** BigInt(Math.max(a.scale - places, 0));
  return { units: divRound(num, den), scale: places };
}

function divRound(num: bigint, den: bigint): bigint {
  const negative = num < 0n;
  const n = negative ? -num : num;
  const q = (2n * n + den) / (2n * den); // half away from zero on the magnitude
  return negative ? -q : q;
}

/** Round to `places` decimals, half away from zero. Never widens the scale. */
export function roundExact(a: Exact, places: number): Exact {
  if (a.scale <= places) return a;
  return { units: divRound(a.units, 10n ** BigInt(a.scale - places)), scale: places };
}

/**
 * Plain text of `a` with exactly `places` decimals (padded), rounded half away
 * from zero. A value that rounds to zero has no sign (`-0.004` -> `0.00`).
 */
export function toFixedExact(a: Exact, places: number): string {
  const r = a.scale > places
    ? roundExact(a, places)
    : { units: a.units * 10n ** BigInt(places - a.scale), scale: places };
  return plain(r.units, r.scale);
}

/** Plain text of `a` with its own scale, trailing zeros trimmed. */
export function toPlainExact(a: Exact): string {
  let { units, scale } = a;
  while (scale > 0 && units % 10n === 0n) {
    units /= 10n;
    scale -= 1;
  }
  return plain(units, scale);
}

function plain(units: bigint, scale: number): string {
  const negative = units < 0n;
  const digits = (negative ? -units : units).toString().padStart(scale + 1, "0");
  const int = digits.slice(0, digits.length - scale);
  const frac = digits.slice(digits.length - scale);
  const body = scale > 0 ? `${int}.${frac}` : int;
  return negative ? `-${body}` : body;
}

/** `1234567` -> `1,234,567` (digits only, no sign). */
export function groupDigits(int: string): string {
  return int.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/**
 * A number string as grouped en-US text with at most `maxPlaces` decimals,
 * rounded half away from zero, trailing zeros trimmed. Not a number: as given.
 */
export function formatGroupedExact(raw: string, maxPlaces: number): string {
  const a = parseExact(raw);
  if (!a) return raw;
  const text = toPlainExact(roundExact(a, maxPlaces));
  const negative = text.startsWith("-");
  const [int, frac] = (negative ? text.slice(1) : text).split(".");
  return `${negative ? "-" : ""}${groupDigits(int)}${frac ? `.${frac}` : ""}`;
}

/** Fraction digits `raw` needs once rounded to at most `max` places. */
export function fractionDigitsExact(raw: string, max: number): number {
  const a = parseExact(raw);
  if (!a) return 0;
  const text = toPlainExact(roundExact(a, max));
  const dot = text.indexOf(".");
  return dot === -1 ? 0 : text.length - dot - 1;
}
