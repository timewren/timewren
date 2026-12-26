import type { NextRequest } from "next/server";
import { getLocale } from "next-intl/server";
import { DEFAULT_LOCALE, isAvailableLocale, type Locale } from "@/i18n/config";
import { runWithBrand, textBrandFromHeaders, tr } from "@/i18n/server-text";
import {
  claimPaymentLink,
  isPaymentLinkUsed,
  PAYMENT_LINK_PATH,
  resolvePaymentLink,
  verifyPaymentLinkToken,
} from "@/lib/billing/payment-link";
import {
  formatOutstanding,
  getLinkInvoice,
  type LinkInvoice,
} from "@/lib/billing/payment-link-invoice";
import { getBrand } from "@/lib/brand";
import { db } from "@/lib/db";
import {
  actionButtonStyle,
  actionLink,
  actionPage,
  actionText,
  escapeHtml,
  redirectHead,
} from "@/lib/email/action-page";
import { getRecipientLocale } from "@/lib/email/recipient-locale";
import { appUrlEnv } from "@/lib/runtime-env";
import {
  getClientIp,
  ipRateLimitKey,
  rateLimiter,
} from "@/lib/utils/rate-limiter";
import { captureRouteError } from "@/lib/utils/sentry";

// Tokenet står i URL'en: ingen cache, og siden sender kun origin som referrer,
// også til vores egne sider (PERSONAL_LINK_PATHS i next.config.ts).
const PRIVATE_HEADERS = {
  "cache-control": "no-store",
  "x-robots-tag": "noindex, nofollow",
};

type Page =
  | { kind: "invalid" | "failed" | "limited" }
  | {
      kind: "confirm" | "paid" | "cancelled" | "credited";
      invoice: LinkInvoice;
    }
  | { kind: "redirect"; payUrl: string };

const STATUS: Record<Page["kind"], number> = {
  confirm: 200,
  redirect: 200,
  paid: 200,
  cancelled: 200,
  credited: 200,
  invalid: 410,
  limited: 429,
  failed: 502,
};

function pageBrandFor(request: NextRequest) {
  const key = textBrandFromHeaders(request.headers);
  const settings = "/dashboard/settings/subscription";
  return key
    ? {
        name: getBrand(key).name,
        icon: "/brand/timewren/mark-64.png",
        settingsUrl: settings,
      }
    : {
        name: "TimeTrack",
        icon: "/brand/tt-ikon-64.png",
        settingsUrl: `${appUrlEnv() ?? ""}${settings}`,
      };
}

async function pageLocale(userId: string | undefined): Promise<Locale> {
  if (userId) return getRecipientLocale({ userId });
  const requestLocale = await getLocale();
  return isAvailableLocale(requestLocale) ? requestLocale : DEFAULT_LOCALE;
}

/**
 * Hvad linket viser nu. Adgang og faktura hentes ved hvert kald, og intet
 * ændres. "confirm" betyder, at fakturaen kan betales med linket.
 */
async function currentPage(
  token: string,
  claims: ReturnType<typeof verifyPaymentLinkToken>,
): Promise<Page> {
  const link = claims && (await resolvePaymentLink(db, claims));
  if (!link) return { kind: "invalid" };
  let invoice: LinkInvoice | null;
  try {
    invoice = await getLinkInvoice(claims.provider, link.sub, claims.invoiceId);
  } catch (err) {
    // Ingen token, URL eller kundedata i fejlrapporten.
    captureRouteError(new Error("Payment link: invoice lookup failed"), {
      route: PAYMENT_LINK_PATH,
      type: "api",
      extra: {
        error: err instanceof Error ? err.name : "unknown",
        status: (err as { status?: number } | null)?.status,
      },
    });
    return { kind: "failed" };
  }
  if (!invoice) return { kind: "invalid" };
  if (invoice.state !== "open") return { kind: invoice.state, invoice };
  if (
    !link.inArrears ||
    !invoice.payUrl ||
    (await isPaymentLinkUsed(db, token))
  ) {
    return { kind: "invalid" };
  }
  return { kind: "confirm", invoice };
}

async function renderPage(
  request: NextRequest,
  page: Page,
  userId: string | undefined,
  token: string,
) {
  const brand = pageBrandFor(request);
  const locale = await pageLocale(userId);
  const values =
    "invoice" in page
      ? {
          number: escapeHtml(page.invoice.number),
          amount: escapeHtml(formatOutstanding(page.invoice, locale)),
        }
      : undefined;
  const text = (key: string) =>
    tr("serverMisc", `paymentLink.${key}`, values, locale);

  let body = actionText(await text(`${page.kind}Text`));
  let head = "";
  if (page.kind === "confirm") {
    body += `
<form method="POST" action="${PAYMENT_LINK_PATH}?token=${encodeURIComponent(token)}" style="margin:0 0 20px;">
<button type="submit" style="${actionButtonStyle}">${await text("confirmButton")}</button>
</form>
${actionText(await text("cardNote"))}`;
  } else if (page.kind === "redirect") {
    body += `\n${actionLink(page.payUrl, await text("continueButton"))}`;
    head = redirectHead(page.payUrl);
  } else if (page.kind !== "limited") {
    body += `\n<a href="${brand.settingsUrl}" style="${actionButtonStyle}">${await text("loginButton")}</a>`;
  }
  return actionPage(
    await text(`${page.kind}Title`),
    body,
    STATUS[page.kind],
    locale,
    brand,
    PRIVATE_HEADERS,
    head,
  );
}

async function handle(request: NextRequest, pay: boolean) {
  const token = request.nextUrl.searchParams.get("token") ?? "";
  // Uden login: throttle pr. IP, også opslagene hos betalingsudbyderen.
  const limit = await rateLimiter.check(
    ipRateLimitKey(getClientIp(request.headers), "paymentLink"),
    "paymentLink",
  );
  if (!limit.allowed) {
    return renderPage(request, { kind: "limited" }, undefined, token);
  }
  const claims = verifyPaymentLinkToken(token);
  let page = await currentPage(token, claims);
  if (pay && claims && page.kind === "confirm" && page.invoice.payUrl) {
    // Først her bruges linket op, så en fejl hos udbyderen ikke koster det.
    page = (await claimPaymentLink(db, token, claims))
      ? { kind: "redirect", payUrl: page.invoice.payUrl }
      : { kind: "invalid" };
  }
  return renderPage(request, page, claims?.userId, token);
}

/**
 * Linket i mailen. GET (og HEAD, som Next svarer på med GET) ændrer intet:
 * mailscannere følger links. Siden viser fakturaen og en knap, som POST'er.
 */
export function GET(request: NextRequest) {
  return runWithBrand(textBrandFromHeaders(request.headers), () =>
    handle(request, false),
  );
}

/** Bruger linket op og sender kunden til fakturaens betalingsside. */
export function POST(request: NextRequest) {
  return runWithBrand(textBrandFromHeaders(request.headers), () =>
    handle(request, true),
  );
}
