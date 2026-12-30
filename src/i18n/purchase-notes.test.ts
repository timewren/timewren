/**
 * Teksten før et køb skal sige det, kunden skal vide, før der betales: et nyt køb
 * betales fuldt ud, det gælder med det samme, og det allerede betalte trækkes
 * ikke fra. "Annulleres automatisk" kan læses, som om man ikke betaler for begge.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { describe, expect, it } from "vitest";

const root = "src/i18n/messages";
const languages = readdirSync(root).filter((name) =>
  statSync(`${root}/${name}`).isDirectory(),
);

const notes = (language: string): { seats: string; upgrade: string } => {
  const messages = JSON.parse(
    readFileSync(`${root}/${language}/settingsSubscription.json`, "utf8"),
  );
  return { seats: messages.seats.note, upgrade: messages.upgrade.note };
};

/**
 * Pr. sprog: ordet fra den gamle tekst og de udsagn, der skal stå. I rækkefølge:
 * hele det nye betales, det gælder med det samme, og det betalte trækkes ikke
 * fra. Ved opgradering også, at ekstra pladser skal købes igen.
 */
const wording: Record<
  string,
  {
    old: RegExp;
    seats: [string, string, string];
    upgrade: [string, string, string, string];
  }
> = {
  cs: {
    old: /zruší/i,
    seats: ["za celý nový počet", "platí hned", "se neodečítá"],
    upgrade: [
      "platíš za něj celou cenu",
      "platí hned",
      "se neodečítá",
      "koupit znovu",
    ],
  },
  da: {
    old: /annuller/i,
    seats: ["hele det nye antal", "gælder med det samme", "trækkes ikke fra"],
    upgrade: [
      "for hele planen",
      "gælder med det samme",
      "trækkes ikke fra",
      "skal købes igen",
    ],
  },
  de: {
    old: /gekündigt/i,
    seats: ["die gesamte neue Anzahl", "gilt sofort", "wird nicht abgezogen"],
    upgrade: [
      "den vollen Preis",
      "gilt sofort",
      "wird nicht abgezogen",
      "neu kaufen",
    ],
  },
  en: {
    old: /cancel/i,
    seats: ["the whole new number", "applies right away", "is not deducted"],
    upgrade: [
      "for the whole plan",
      "applies right away",
      "is not deducted",
      "must be bought again",
    ],
  },
  es: {
    old: /cancela/i,
    seats: [
      "todo el nuevo número",
      "se aplica de inmediato",
      "no se descuenta",
    ],
    upgrade: [
      "por el plan completo",
      "se aplica de inmediato",
      "no se descuenta",
      "comprarlas de nuevo",
    ],
  },
  fi: {
    old: /perutaan/i,
    seats: ["koko uudesta määrästä", "voimassa heti", "ei vähennetä"],
    upgrade: [
      "koko paketista",
      "voimassa heti",
      "ei vähennetä",
      "ostettava uudelleen",
    ],
  },
  fr: {
    old: /résili/i,
    seats: [
      "la totalité du nouveau nombre",
      "s'applique immédiatement",
      "n'est pas déduit",
    ],
    upgrade: [
      "en payez la totalité",
      "s'applique immédiatement",
      "n'est pas déduit",
      "doivent être rachetées",
    ],
  },
  it: {
    old: /annullat/i,
    seats: ["l'intero nuovo numero", "vale da subito", "non viene detratto"],
    upgrade: [
      "lo paghi per intero",
      "vale da subito",
      "non viene detratto",
      "acquistate di nuovo",
    ],
  },
  ja: {
    old: /解約/,
    seats: ["新しい席数の全額", "すぐに適用され", "差し引かれません"],
    upgrade: [
      "プランの全額",
      "すぐに適用され",
      "差し引かれません",
      "もう一度購入",
    ],
  },
  ko: {
    old: /해지/,
    seats: ["새 수량 전체", "바로 적용되고", "차감되지 않아요"],
    upgrade: [
      "플랜 전체 금액",
      "바로 적용되고",
      "차감되지 않아요",
      "다시 구매해야",
    ],
  },
  nb: {
    old: /sies automatisk opp/i,
    seats: ["hele det nye antallet", "gjelder med en gang", "trekkes ikke fra"],
    upgrade: [
      "for hele planen",
      "gjelder med en gang",
      "trekkes ikke fra",
      "må kjøpes på nytt",
    ],
  },
  nl: {
    old: /opgezegd/i,
    seats: ["het hele nieuwe aantal", "geldt meteen", "wordt niet verrekend"],
    upgrade: [
      "de volledige prijs",
      "geldt meteen",
      "wordt niet verrekend",
      "opnieuw kopen",
    ],
  },
  pl: {
    old: /anulowan/i,
    seats: ["za całą nową liczbę", "obowiązuje od razu", "nie jest odliczana"],
    upgrade: [
      "za cały plan",
      "obowiązuje od razu",
      "nie jest odliczana",
      "kupić ponownie",
    ],
  },
  pt: {
    old: /cancelad/i,
    seats: [
      "novo número completo",
      "aplica-se de imediato",
      "não é descontado",
    ],
    upgrade: [
      "pelo plano completo",
      "aplica-se de imediato",
      "não é descontado",
      "comprados novamente",
    ],
  },
  "pt-BR": {
    old: /cancelad/i,
    seats: ["novo número completo", "vale imediatamente", "não é descontado"],
    upgrade: [
      "pelo plano completo",
      "vale imediatamente",
      "não é descontado",
      "compradas novamente",
    ],
  },
  sv: {
    old: /avslutas automatiskt/i,
    seats: ["hela det nya antalet", "gäller direkt", "dras inte av"],
    upgrade: [
      "för hela planen",
      "gäller direkt",
      "dras inte av",
      "måste köpas igen",
    ],
  },
  tr: {
    old: /iptal/i,
    seats: ["yeni sayının tamamı", "hemen geçerli olur", "düşülmez"],
    upgrade: [
      "planın tamamı",
      "hemen geçerli olur",
      "düşülmez",
      "yeniden satın alman",
    ],
  },
  "zh-Hans": {
    old: /取消/,
    seats: ["新的总数量", "立即生效", "不会抵扣"],
    upgrade: ["整个套餐", "立即生效", "不会抵扣", "重新购买"],
  },
};

describe("teksterne før køb af pladser og opgradering", () => {
  it("alle sprog er med", () => {
    expect(Object.keys(wording).sort()).toEqual([...languages].sort());
  });

  describe.each(languages)("%s", (language) => {
    const { seats, upgrade } = notes(language);

    it.each(wording[language].seats)("pladser: %s", (fact) => {
      expect(seats).toContain(fact);
    });

    it.each(wording[language].upgrade)("opgradering: %s", (fact) => {
      expect(upgrade).toContain(fact);
    });

    it("siger ikke, at det gamle annulleres", () => {
      expect(seats).not.toMatch(wording[language].old);
      expect(upgrade).not.toMatch(wording[language].old);
    });

    it("har kun pladsholderen {max}, og kun ved pladser", () => {
      expect(seats.match(/\{[^}]*\}/g)).toEqual(["{max}"]);
      expect(upgrade).not.toMatch(/[{}]/);
    });
  });
});
