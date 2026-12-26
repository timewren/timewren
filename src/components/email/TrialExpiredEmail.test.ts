import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { mailBrandFor } from "@/lib/email/mail-brand";
import { renderEmail } from "@/lib/email/render-email";
import { TrialExpiredEmail } from "./TrialExpiredEmail";

// #1290: mailen skal sige, hvad der ændrer sig på Gratis, hvem der er sat på
// pause, og have én knap til abonnementet.

const base = {
  userName: "Anna",
  upgradeUrl: "https://example.com/dashboard/settings/subscription",
  pausedMembers: [] as string[],
  activeClients: 1,
  maxSeats: 3,
  maxActiveClients: 3,
};

const mail = (props: Partial<typeof base> & { locale?: string } = {}) =>
  renderEmail(createElement(TrialExpiredEmail, { ...base, ...props }));

describe("TrialExpiredEmail", () => {
  it("fortæller en solo-konto om Gratis' grænser og linker til planerne", async () => {
    const { html, text } = await mail();
    expect(text).toContain("Din prøveperiode er slut");
    expect(text).toContain(
      "Gratis har plads til 3 brugere og 3 aktive kunder.",
    );
    expect(text).not.toMatch(/sat på pause/);
    expect(text).not.toMatch(/aktive kunder\. De bliver liggende/);
    expect(html).toContain(base.upgradeUrl);
    expect(text).toContain("Administrér abonnement");
    expect(text).not.toMatch(/vælg en plan|opgrad/i);
    // Én knap: abonnementssiden er det eneste link til appen i indholdet.
    expect(html.split(base.upgradeUrl)).toHaveLength(2);
  });

  it("viser grænserne fra props, ikke faste tal", async () => {
    const { text } = await mail({ maxSeats: 5, maxActiveClients: 7 });
    expect(text).toContain(
      "Gratis har plads til 5 brugere og 7 aktive kunder.",
    );
  });

  it("nævner kundeloftet, når kontoen allerede er på eller over det", async () => {
    const at = await mail({ activeClients: 3 });
    expect(at.text).toContain("Kontoen har 3 aktive kunder.");
    expect(at.text).toContain("færre end 3 aktive");
    const over = await mail({ activeClients: 8 });
    expect(over.text).toContain("Kontoen har 8 aktive kunder.");
    const under = await mail({ activeClients: 2 });
    expect(under.text).not.toContain("Kontoen har");
  });

  it("lister de pausede brugere i både HTML og tekstversion", async () => {
    const { html, text } = await mail({
      pausedMembers: ["Bo Berg", "Cia Holm"],
    });
    expect(text).toContain("2 brugere er sat på pause");
    for (const part of [html, text]) {
      expect(part).toContain("Bo Berg");
      expect(part).toContain("Cia Holm");
    }
    expect(text).toContain("Ejeren og de næste i rækken beholder adgangen.");
  });

  it("bruger ental for én pauset bruger", async () => {
    const { text } = await mail({ pausedMembers: ["Bo"] });
    expect(text).toContain("1 bruger er sat på pause");
  });

  it("nævner hver pauset bruger ved navn, også i en lang liste", async () => {
    // 14 medlemmer: 11 sat på pause. Ejeren skal kunne se, hvem det er.
    const names = Array.from(
      { length: 11 },
      (_, i) => `Medlem ${String(i + 1).padStart(2, "0")}`,
    );
    const { html, text } = await mail({ pausedMembers: names });
    expect(text).toContain("11 brugere er sat på pause");
    for (const name of names) {
      expect(text).toContain(name);
      expect(html).toContain(name);
    }
  });

  it("taler modtagerens sprog", async () => {
    const { text } = await mail({ locale: "en", pausedMembers: ["Bo"] });
    expect(text).toContain("Your trial has ended");
    expect(text).toContain("1 user has been paused");
    expect(text).toContain("Free has room for 3 users and 3 active clients.");
  });

  it("følger kontoens brand", async () => {
    const { html, text } = await renderEmail(
      createElement(TrialExpiredEmail, {
        ...base,
        mailBrand: mailBrandFor("timewren"),
      }),
    );
    expect(text).toContain("TimeWren");
    expect(html).not.toMatch(/timetrack/i);
  });
});
