import { describe, expect, it } from "vitest";
import { mailAppFor } from "./mail-app";

describe("mailAppFor", () => {
  it.each([
    ["anne@gmail.com", "gmail"],
    [" Anne@GoogleMail.com ", "gmail"],
    ["bo@hotmail.dk", "outlook"],
    ["bo@live.dk", "outlook"],
    ["cy@me.com", "icloud"],
    ["di@yahoo.dk", "yahoo"],
    ["ea@proton.me", "proton"],
  ])("%s → %s", (email, app) => {
    expect(mailAppFor(email)?.app).toBe(app);
  });

  it.each(["mads@firma.dk", "ikke-en-adresse", "x@gmail.com.evil.dk", ""])(
    "ingen genvej for %s",
    (email) => {
      expect(mailAppFor(email)).toBeNull();
    },
  );

  it("linker kun til https-webmail", () => {
    expect(mailAppFor("a@gmail.com")?.url).toMatch(/^https:\/\//);
  });
});
