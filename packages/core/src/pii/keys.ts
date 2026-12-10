/**
 * Key-name rule (ADR-7 layer 1): a field whose name says it holds personal data
 * is masked whatever its value looks like, numbers included (B-10).
 *
 * Names are split into words (camelCase, snake_case, kebab-case) and matched by
 * word, so "hotel" does not match "tel" and "business" does not match "sin".
 */
import type { PiiKind } from "./kinds.ts";

const KEYWORDS: Record<string, PiiKind> = {
  email: "email",
  phone: "phone",
  mobile: "phone",
  tel: "phone",
  ssn: "ssn",
  sin: "sin",
  card: "card",
  pan: "card",
  iban: "iban",
  dob: "dob",
  birth: "dob",
  address: "address",
  postal: "address",
  zip: "address",
  password: "secret",
  secret: "secret",
  token: "secret",
};

// Run-together words that the split cannot separate.
const COMPOUNDS: Record<string, PiiKind> = {
  zipcode: "address",
  postcode: "address",
  creditcard: "card",
  cardnumber: "card",
  passwd: "secret",
  birthday: "dob",
  birthdate: "dob",
  dateofbirth: "dob",
  telephone: "phone",
  cellphone: "phone",
};

// Long keywords also match as a prefix or suffix of one word ("emailaddress",
// "phonenumber", "useremail", "apitoken"); short ones (tel, sin, pan…) only alone.
const AFFIX_MIN = 5;

function words(key: string): string[] {
  return key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter(Boolean);
}

function wordKind(word: string): PiiKind | null {
  for (const w of [word, word.replace(/es$/, ""), word.replace(/s$/, "")]) {
    const hit = KEYWORDS[w] ?? COMPOUNDS[w];
    if (hit) return hit;
  }
  for (const [kw, kind] of Object.entries(KEYWORDS)) {
    if (kw.length >= AFFIX_MIN && word.length > kw.length && (word.startsWith(kw) || word.endsWith(kw))) return kind;
  }
  return null;
}

/** The kind a field name implies, or null. */
export function keyKind(key: string): PiiKind | null {
  if (key.length > 64) return null;
  for (const w of words(key)) {
    const kind = wordKind(w);
    if (kind) return kind;
  }
  return null;
}
