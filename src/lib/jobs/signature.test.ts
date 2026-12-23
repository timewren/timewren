import { describe, expect, it } from "vitest";
import { strokesToPath } from "@/components/jobs/SignaturePad";
import {
  SIGNATURE_PATH_FORMAT,
  signatureSchema,
  visibleStrokeLength,
} from "./signature";

describe("underskrift: kun en synlig streg tæller", () => {
  it("en streg godtages", () => {
    expect(signatureSchema.safeParse("M 10 10 L 50 60 L 90 80").success).toBe(
      true,
    );
    expect(visibleStrokeLength("M 0 0 L 30 40")).toBe(50);
  });

  it("mellemrum alene afvises", () => {
    expect(signatureSchema.safeParse("          ").success).toBe(false);
  });

  it("tre enkelttryk (kun M) afvises", () => {
    const taps = "M 10 10 M 200 100 M 400 150";
    expect(visibleStrokeLength(taps)).toBe(0);
    expect(signatureSchema.safeParse(taps).success).toBe(false);
  });

  it("L til samme punkt og en prik på få pixel afvises", () => {
    expect(signatureSchema.safeParse("M 10 10 L 10 10 L 10 10").success).toBe(
      false,
    );
    expect(signatureSchema.safeParse("M 10 10 L 12 12").success).toBe(false);
  });

  it("markup afvises stadig, også med en ellers gyldig streg", () => {
    expect(visibleStrokeLength("M 10 10 L 50 50")).toBeGreaterThan(56);
    expect(signatureSchema.safeParse("M 10 10 L 50 50").success).toBe(true);
    expect(signatureSchema.safeParse("M 10 10 L 50 50<>").success).toBe(false);
  });

  it("formatfilteret afviser selv markup og fremmede tegn (uafhængigt af stregberegningen)", () => {
    expect(SIGNATURE_PATH_FORMAT.test("M 10 10 L 50 50")).toBe(true);
    for (const bad of [
      "M 10 10 L 50 50<>",
      '<svg onload="x">',
      "M 10 10 L 50 50 Z",
      "M 10 10 L 50 50\n",
    ]) {
      expect(SIGNATURE_PATH_FORMAT.test(bad)).toBe(false);
    }
  });

  it("andre skilletegn end SignaturePads enkelte mellemrum afvises", () => {
    // Chromium: getTotalLength() = 0 for "M,,10 10 L 50 50"
    for (const bad of [
      "M,,10 10 L 50 50",
      "M 10,10 L 50,50",
      "M  10 10 L 50 50",
      " M 10 10 L 50 50",
      "M 10 10 L 50 50 ",
      "M 10.5 10 L 50 50",
      "M\t10 10 L 50 50",
    ]) {
      expect(visibleStrokeLength(bad)).toBe(0);
      expect(signatureSchema.safeParse(bad).success).toBe(false);
    }
    // Det, SignaturePad faktisk skriver, godtages stadig
    expect(
      signatureSchema.safeParse(
        strokesToPath([
          [
            [10, 10],
            [50, 50],
          ],
        ]),
      ).success,
    ).toBe(true);
  });

  it("en streg helt uden for feltet afvises", () => {
    const outside = "M 900 900 L 950 950";
    expect(visibleStrokeLength(outside)).toBe(0);
    expect(signatureSchema.safeParse(outside).success).toBe(false);
    // Én streg inde og ét punkt udenfor: hele stien er ugyldig
    expect(signatureSchema.safeParse("M 10 10 L 90 80 L 601 80").success).toBe(
      false,
    );
  });

  it("en sti uden gyldigt startpunkt afvises", () => {
    const noStart = "L 10 10 L 50 50";
    expect(visibleStrokeLength(noStart)).toBe(0);
    expect(signatureSchema.safeParse(noStart).success).toBe(false);
  });

  it("relative kommandoer og ufuldstændige par afvises", () => {
    expect(signatureSchema.safeParse("M 10 10 l 50 50").success).toBe(false);
    expect(signatureSchema.safeParse("M 10 10 L 50 50 L 70").success).toBe(
      false,
    );
  });
});
