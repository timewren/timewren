import { NextResponse } from "next/server";
import { MAIL_FONT } from "@/components/email/brand";
import { BRAND_LIGHT } from "@/lib/brand/tokens";

/**
 * Den lille selvstændige HTML-side, man lander på fra et link i en mail
 * (afmelding, betaling af en faktura). Kræver hverken login eller JS.
 */

const T = BRAND_LIGHT;
const font = MAIL_FONT.replace(/"/g, "'");

export const actionButtonStyle = `display:inline-block;margin-top:16px;padding:12px 20px;background:${T.gran};color:${T.paaGran};text-decoration:none;border:0;border-radius:8px;font:600 15px/20px ${font};cursor:pointer;`;

export const actionText = (text: string) =>
  `<p style="color:${T.graa};font-size:16px;line-height:1.6;margin:0;">${text}</p>`;

/** Til værdier udefra i sidens HTML. */
export const escapeHtml = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");

/**
 * Siden, der sender videre til et andet origin efter et formular-POST. En
 * HTTP-viderestilling dur ikke: CSP'ens `form-action 'self'` gælder også den,
 * så browseren blokerer den. Meta refresh plus et synligt link virker.
 */
export const redirectHead = (url: string) =>
  `<meta http-equiv="refresh" content="0;url=${escapeHtml(url)}">`;

export const actionLink = (url: string, label: string) =>
  `<a href="${escapeHtml(url)}" style="${actionButtonStyle}">${label}</a>`;

export function actionPage(
  title: string,
  bodyHtml: string,
  status: number,
  locale: string,
  brand: { name: string; icon: string },
  headers: Record<string, string> = {},
  head = "",
): NextResponse {
  const html = `<!DOCTYPE html>
<html lang="${locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}, ${brand.name}</title>${head}</head>
<body style="font-family:${font};background:${T.flade};color:${T.blaek};margin:0;padding:48px 16px;">
<div style="max-width:480px;margin:0 auto;background:${T.papir};border:1px solid ${T.streg};border-radius:14px;padding:32px;">
<img src="${brand.icon}" width="32" height="32" alt="${brand.name}" style="display:block;margin:0 0 20px;">
<h1 style="color:${T.blaek};font-size:22px;line-height:28px;margin:0 0 12px;">${title}</h1>
${bodyHtml}
</div></body></html>`;
  return new NextResponse(html, {
    status,
    headers: { "content-type": "text/html; charset=utf-8", ...headers },
  });
}
