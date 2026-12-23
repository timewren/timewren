import { describe, expect, it } from "vitest";
import { confirmsSignup } from "./confirmed-session";

describe("confirmsSignup", () => {
  const sentTo = "Ny@Firma.dk";

  it("fortsætter, når den nye konto er logget ind og bekræftet", () => {
    expect(
      confirmsSignup(
        { user: { email: "ny@firma.dk", emailVerified: true } },
        sentTo,
      ),
    ).toBe(true);
  });

  it("bliver stående, når en anden konto logger ind i en anden fane", () => {
    expect(
      confirmsSignup(
        { user: { email: "kollega@firma.dk", emailVerified: true } },
        sentTo,
      ),
    ).toBe(false);
  });

  it("bliver stående, når adressen endnu ikke er bekræftet", () => {
    expect(
      confirmsSignup(
        { user: { email: "ny@firma.dk", emailVerified: false } },
        sentTo,
      ),
    ).toBe(false);
    expect(confirmsSignup(null, sentTo)).toBe(false);
  });
});
