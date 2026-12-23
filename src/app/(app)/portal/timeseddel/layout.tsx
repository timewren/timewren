import type { Metadata } from "next";
import { NextIntlClientProvider } from "next-intl";
import { getTranslations } from "next-intl/server";
import { getClientMessages } from "@/i18n/server";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("jobs");
  // Linket er personligt: aldrig i søgemaskiner
  return {
    title: t("portal.metaTitle"),
    robots: { index: false, follow: false },
  };
}

/** Timeseddel via link: portalens tekster plus sagernes. */
export default async function JobTimesheetLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <NextIntlClientProvider
      messages={await getClientMessages("portal", "jobs")}
    >
      {children}
    </NextIntlClientProvider>
  );
}
