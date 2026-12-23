/**
 * "Åbn din mail" på tjek-din-indbakke-siden: en direkte genvej til
 * webmailen for de store udbydere ud fra domænet i adressen. Ukendte
 * domæner (firmamail) får ingen knap; der virker teksten alene.
 */
export type MailApp = "gmail" | "outlook" | "icloud" | "yahoo" | "proton";

const PROVIDERS: Array<{ app: MailApp; url: string; domains: string[] }> = [
  {
    app: "gmail",
    url: "https://mail.google.com/mail/u/0/#inbox",
    domains: ["gmail.com", "googlemail.com"],
  },
  {
    app: "outlook",
    url: "https://outlook.live.com/mail/0/",
    domains: [
      "outlook.com",
      "outlook.dk",
      "hotmail.com",
      "hotmail.dk",
      "live.com",
      "live.dk",
      "msn.com",
    ],
  },
  {
    app: "icloud",
    url: "https://www.icloud.com/mail",
    domains: ["icloud.com", "me.com", "mac.com"],
  },
  {
    app: "yahoo",
    url: "https://mail.yahoo.com/",
    domains: ["yahoo.com", "yahoo.dk", "ymail.com"],
  },
  {
    app: "proton",
    url: "https://mail.proton.me/",
    domains: ["proton.me", "protonmail.com", "pm.me"],
  },
];

export function mailAppFor(
  email: string,
): { app: MailApp; url: string } | null {
  const domain = email.trim().toLowerCase().split("@")[1];
  if (!domain) return null;
  const provider = PROVIDERS.find((p) => p.domains.includes(domain));
  return provider ? { app: provider.app, url: provider.url } : null;
}
