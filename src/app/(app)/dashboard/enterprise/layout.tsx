import { getMessages } from "next-intl/server";
import { enterpriseSectionMessages } from "@/i18n/client-messages";
import { SectionMessages } from "@/i18n/SectionMessages";

// Sektionens egne tekster, så de andre dashboard-sider ikke sender dem i HTML'en.
export default async function EnterpriseLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <SectionMessages messages={enterpriseSectionMessages(await getMessages())}>
      {children}
    </SectionMessages>
  );
}
