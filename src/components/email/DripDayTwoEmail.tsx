import { Link, Text } from "@react-email/components";
import {
  androidStoreAppWorksHere,
  appStoreUrl,
  extensionStoreUrl,
  playStoreUrl,
} from "@/lib/app-stores";
import { brand } from "@/lib/brand";
import { getMarketingUrl } from "@/lib/config";
import { mailT } from "@/lib/email/locale";
import type { MailBrand } from "@/lib/email/mail-brand";
import { isTimeTrackCloud } from "@/lib/marketing-guard";
import {
  PersonalButton,
  PersonalEmailLayout,
  personalText,
} from "./PersonalEmailLayout";

export function DripDayTwoEmail({
  mailBrand,
  userName,
  unsubscribeUrl,
  dashboardUrl,
  locale = "da",
}: {
  mailBrand?: MailBrand;
  userName: string;
  unsubscribeUrl?: string;
  dashboardUrl: string;
  locale?: string;
}) {
  const t = mailT("emailsDrip", locale, mailBrand?.key);
  const key = mailBrand?.key ?? brand.id;
  const download = new URL("/download", mailBrand?.siteUrl ?? getMarketingUrl())
    .href;
  const cloud = isTimeTrackCloud();
  const extension = extensionStoreUrl(key);
  const links = {
    ...(extension ? { extension } : {}),
    ios: cloud ? appStoreUrl(key) : dashboardUrl,
    android: androidStoreAppWorksHere(key, cloud)
      ? (playStoreUrl(key) ?? download)
      : dashboardUrl,
    desktop: download,
  };
  return (
    <PersonalEmailLayout
      mailBrand={mailBrand}
      locale={locale}
      preview={t("dayTwo.preview")}
      unsubscribeUrl={unsubscribeUrl}
      showReplyCta={false}
    >
      <Text style={personalText}>{t("greeting", { name: userName })}</Text>
      <Text style={personalText}>{t("dayTwo.intro")}</Text>
      <PersonalButton href={`${dashboardUrl}?start=timer#hjem-hurtigstart`}>
        {t("dayTwo.button")}
      </PersonalButton>
      <Text style={personalText}>
        {t("dayTwo.apps")}
        <br />
        {Object.entries(links).map(([label, href]) => (
          <span key={label}>
            <Link
              href={href}
              style={{
                color: "inherit",
                textDecoration: "underline",
                display: "inline-block",
                marginRight: 12,
              }}
            >
              {t(`dayTwo.${label}`)}
            </Link>{" "}
          </span>
        ))}
      </Text>
    </PersonalEmailLayout>
  );
}
