/**
 * Value patterns (ADR-7 layer 3). Each detector finds candidate spans with a
 * fixed-shape regex and then checks them with a validator (Luhn, area rules,
 * calendar dates), which is what removes the false positives found in B-11.
 *
 * Every regex here is linear: fixed repetition counts, no nested quantifiers.
 */
import type { PiiKind } from "./kinds.ts";

export interface Span {
  start: number;
  end: number;
  kind: PiiKind;
  replacement: string;
}

// A number must stand on its own: not glued to letters or digits, and not one
// part of a longer dashed/dotted token such as ORD-2026-000123-4567, and not
// the continuation of a space-separated digit run.
const LEFT = String.raw`(?<![A-Za-z0-9_])(?<![A-Za-z0-9_][-./])(?<!\d )`;
const RIGHT = String.raw`(?![A-Za-z0-9_])(?![-./][A-Za-z0-9_])(?! \d)`;

const digitsOf = (s: string) => s.replace(/\D/g, "");

export function luhn(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
}

/** Issuer prefixes of the card networks; rules out ids that start with 0, 1, 7, 8 or 9. */
function cardPrefixOk(d: string): boolean {
  // Visa 4, Mastercard 51-55 and 2221-2720, Amex 34/37, Diners 30/36/38, JCB 35, Discover 6.
  if (/^(4|5[1-5]|3[045678]|6)/.test(d)) return true;
  const p = Number(d.slice(0, 4));
  return p >= 2221 && p <= 2720;
}

const keepLast4 = (d: string) => `[REDACTED:${"*".repeat(Math.max(d.length - 4, 0))}${d.slice(-4)}]`;

interface Detector {
  kind: PiiKind;
  re: RegExp;
  valid: (match: string) => boolean;
  mask: (match: string) => string;
}

const DETECTORS: Detector[] = [
  {
    // Korean resident registration number: YYMMDD-GNNNNNN with a real birth date.
    kind: "krRrn",
    re: new RegExp(`${LEFT}\\d{6}-[1-8]\\d{6}${RIGHT}`, "g"),
    valid: (m) => {
      const yy = Number(m.slice(0, 2));
      const mm = Number(m.slice(2, 4));
      const dd = Number(m.slice(4, 6));
      const g = Number(m[7]);
      const year = (g === 3 || g === 4 || g === 7 || g === 8 ? 2000 : 1900) + yy;
      const date = new Date(Date.UTC(year, mm - 1, dd));
      return mm >= 1 && mm <= 12 && date.getUTCMonth() === mm - 1 && date.getUTCDate() === dd;
    },
    mask: () => "[REDACTED:rrn]",
  },
  {
    // US SSN 123-45-6789: area not 000, 666 or 9xx; group not 00; serial not 0000.
    kind: "ssn",
    re: new RegExp(`${LEFT}\\d{3}([- ])\\d{2}\\1\\d{4}${RIGHT}`, "g"),
    valid: (m) => {
      const d = digitsOf(m);
      const area = d.slice(0, 3);
      return area !== "000" && area !== "666" && area[0] !== "9" && d.slice(3, 5) !== "00" && d.slice(5) !== "0000";
    },
    mask: () => "[REDACTED:ssn]",
  },
  {
    // Canadian SIN 123-456-789 / 123 456 789 with a Luhn check digit. 8xx is never issued.
    kind: "sin",
    re: new RegExp(`${LEFT}\\d{3}([- ])\\d{3}\\1\\d{3}${RIGHT}`, "g"),
    valid: (m) => {
      const d = digitsOf(m);
      return d[0] !== "8" && luhn(d);
    },
    mask: () => "[REDACTED:sin]",
  },
  {
    // Payment card: 13-19 digits in one run or in the usual 4-4-4-4(-3), 4-6-5, 4-6-4 groups.
    kind: "card",
    re: new RegExp(
      `${LEFT}(?:\\d{13,19}|\\d{4}([ -])\\d{4}\\1\\d{4}\\1\\d{4}(?:\\1\\d{3})?|\\d{4}([ -])\\d{6}\\2\\d{4,5})${RIGHT}`,
      "g",
    ),
    valid: (m) => {
      const d = digitsOf(m);
      return d.length >= 13 && d.length <= 19 && cardPrefixOk(d) && luhn(d);
    },
    mask: (m) => keepLast4(digitsOf(m)),
  },
  {
    // North American numbers: +1 or a separator/parenthesis format. Area code and
    // exchange start with 2-9, which rules out SKU-like ids such as 100-200-3000.
    kind: "phone",
    re: new RegExp(
      `${LEFT}(?:\\+1\\d{10}|(?:\\+1[ .-]?|1[ .-])?(?:\\(\\d{3}\\) ?|\\d{3}[ .-])\\d{3}[ .-]\\d{4})${RIGHT}`,
      "g",
    ),
    valid: (m) => {
      let d = digitsOf(m);
      if (d.length === 11) d = d.slice(1);
      return d.length === 10 && d[0]! >= "2" && d[3]! >= "2";
    },
    mask: () => "[REDACTED:phone]",
  },
  {
    // Korean mobile numbers: 010-1234-5678, 01012345678, +82 10-1234-5678.
    kind: "phone",
    re: new RegExp(`${LEFT}(?:01[016789]-\\d{3,4}-\\d{4}|01[016789]\\d{7,8}|\\+82[ -]?10[ -]?\\d{4}[ -]?\\d{4})${RIGHT}`, "g"),
    valid: () => true,
    mask: () => "[REDACTED:phone]",
  },
];

const LOCAL_CHAR = /[A-Za-z0-9._%+-]/;
const DOMAIN_CHAR = /[A-Za-z0-9.-]/;
const DOMAIN = /^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/;

/**
 * Linear-time email finder. A single regex backtracks quadratically on long
 * strings without "@" (B-03), so this scans outward from each "@" instead.
 */
function findEmails(input: string, out: Span[]) {
  let at = input.indexOf("@");
  let floor = 0; // nothing before this index can start a new match
  while (at !== -1) {
    let start = at;
    while (start > floor && LOCAL_CHAR.test(input[start - 1]!)) start--;
    let end = at + 1;
    while (end < input.length && DOMAIN_CHAR.test(input[end]!)) end++;
    while (end > at + 1 && /[.-]/.test(input[end - 1]!)) end--;
    if (start < at && DOMAIN.test(input.slice(at + 1, end))) {
      out.push({ start, end, kind: "email", replacement: "[REDACTED:email]" });
      floor = end;
    }
    at = input.indexOf("@", Math.max(at + 1, floor));
  }
}

/**
 * Finds PII spans in a string, without overlaps (earliest, then longest wins).
 * `only` limits the search to some kinds (inside an `allow` field).
 */
export function findPii(input: string, only?: ReadonlySet<PiiKind>): Span[] {
  const found: Span[] = [];
  if ((!only || only.has("email")) && input.includes("@")) findEmails(input, found);
  // Every numeric pattern needs at least 9 digits; skip the regexes for short or digit-free text.
  if (/\d/.test(input)) {
    for (const det of DETECTORS) {
      if (only && !only.has(det.kind)) continue;
      det.re.lastIndex = 0;
      for (let m = det.re.exec(input); m; m = det.re.exec(input)) {
        if (det.valid(m[0])) {
          found.push({ start: m.index, end: m.index + m[0].length, kind: det.kind, replacement: det.mask(m[0]) });
        }
      }
    }
  }
  if (found.length < 2) return found;
  found.sort((a, b) => a.start - b.start || b.end - a.end);
  const kept: Span[] = [];
  let lastEnd = -1;
  for (const s of found) {
    if (s.start >= lastEnd) {
      kept.push(s);
      lastEnd = s.end;
    }
  }
  return kept;
}
