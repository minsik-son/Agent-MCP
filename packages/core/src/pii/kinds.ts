/** What a masked value was. Counts by kind go to the audit log (never the values). */
export type PiiKind =
  | "email"
  | "phone"
  | "card"
  | "sin"
  | "ssn"
  | "krRrn"
  | "iban"
  | "dob"
  | "address"
  | "secret"
  /** A whole field masked by the project's masking policy. */
  | "field";

export type MaskCounts = Partial<Record<PiiKind, number>>;

/**
 * ADR-7 default policy: these are masked even inside a field the business marked
 * `allow` (Enterprise contracts aside, which the MVP does not have).
 */
export const NEVER_ALLOWED: ReadonlySet<PiiKind> = new Set<PiiKind>(["card", "sin", "ssn", "krRrn"]);

export function bump(counts: MaskCounts, kind: PiiKind, n = 1) {
  counts[kind] = (counts[kind] ?? 0) + n;
}
