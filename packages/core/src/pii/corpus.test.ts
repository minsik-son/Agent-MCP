import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { maskPii } from "./index.ts";

interface Corpus {
  positive: { kind: string; input: unknown }[];
  negative: { note: string; input: unknown }[];
}

const corpus = JSON.parse(readFileSync(new URL("../pii.corpus.json", import.meta.url), "utf8")) as Corpus;

describe("PII corpus (ADR-7 quality bar)", () => {
  it("has 60 positive and 60 negative cases", () => {
    expect(corpus.positive).toHaveLength(60);
    expect(corpus.negative).toHaveLength(60);
  });

  it("masks at least 95% of the positive cases", () => {
    const missed = corpus.positive.filter((c) => JSON.stringify(maskPii(c.input).value) === JSON.stringify(c.input));
    const recall = 1 - missed.length / corpus.positive.length;
    if (missed.length) console.warn("PII corpus misses:", JSON.stringify(missed));
    expect(recall).toBeGreaterThanOrEqual(0.95);
  });

  it("has no false positives", () => {
    const flagged = corpus.negative
      .map((c) => ({ ...c, output: maskPii(c.input).value }))
      .filter((c) => JSON.stringify(c.output) !== JSON.stringify(c.input));
    expect(flagged).toEqual([]);
  });

  it("counts the expected kind for every positive case", () => {
    for (const c of corpus.positive) {
      expect(maskPii(c.input).counts, JSON.stringify(c.input)).toHaveProperty(c.kind);
    }
  });
});
