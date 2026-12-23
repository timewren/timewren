import { describe, expect, it } from "vitest";
import { bucketQuantile, latencyBucketMs, syncSeenKey } from "../sync-latency";

describe("latencyBucketMs", () => {
  it("lægger en latens i den mindste spand, den passer i", () => {
    expect(latencyBucketMs(0)).toBe(500);
    expect(latencyBucketMs(500)).toBe(500);
    expect(latencyBucketMs(501)).toBe(1_000);
    expect(latencyBucketMs(12_000)).toBe(15_000);
    expect(latencyBucketMs(299_999)).toBe(300_000);
    expect(latencyBucketMs(10_000_000)).toBe(300_000);
  });
});

describe("bucketQuantile", () => {
  it("finder spanden, hvor den kumulerede andel når kvantilen", () => {
    const buckets = [
      { bucketMs: 5_000, count: 2 },
      { bucketMs: 1_000, count: 5 },
      { bucketMs: 30_000, count: 3 },
    ];
    // 10 målinger: 5 ≤ 1 s, 7 ≤ 5 s, 10 ≤ 30 s
    expect(bucketQuantile(buckets, 0.5)).toBe(1_000);
    expect(bucketQuantile(buckets, 0.6)).toBe(5_000);
    expect(bucketQuantile(buckets, 0.9)).toBe(30_000);
  });

  it("giver null uden målinger", () => {
    expect(bucketQuantile([], 0.5)).toBeNull();
    expect(bucketQuantile([{ bucketMs: 500, count: 0 }], 0.5)).toBeNull();
  });
});

describe("syncSeenKey", () => {
  // Uafhængig testvektor, beregnet med openssl (HMAC-SHA256 med
  // testhemmeligheden fra vitest.config.ts over
  // "timer-sync-seen\0<session>\0<kilde>"). Et almindeligt hash, en
  // konstant eller en anden hemmelighed giver en anden værdi.
  const session = "00000000-0000-4000-8000-000000000001";

  it("er en HMAC med serverens hemmelighed af session og læsende kilde", () => {
    expect(syncSeenKey(session, "web")).toBe(
      "9835f957cb8675f1912355b533abea2c58607e15149c841b9375c94b1319aa92",
    );
    expect(syncSeenKey(session, "extension")).toBe(
      "f86bfc8bbc8c5c6b8acbc289e9f5e9c8de467e172e53198bbbe3f90a5632ce55",
    );
  });
});
