import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { loadMessages } from "@/i18n/messages/load";
import { WeekSummary } from "./week-summary";

const messages = await loadMessages("da");

function render(entry: { isBillable: boolean; isPrepaid: boolean }) {
  return renderToStaticMarkup(
    <NextIntlClientProvider locale="da" messages={messages}>
      <WeekSummary
        entries={[
          {
            hours: "2",
            clientId: "c1",
            projectId: null,
            client: { id: "c1", name: "Kunde", defaultHourlyRate: "500" },
            ...entry,
          },
        ]}
        userDefaultRate={null}
      />
    </NextIntlClientProvider>,
  );
}

it("ugens omsætning tæller klippekorttid, men ikke anden ikke-fakturerbar tid", () => {
  expect(render({ isBillable: false, isPrepaid: true })).toContain("1.000");
  expect(render({ isBillable: true, isPrepaid: false })).toContain("1.000");
  expect(render({ isBillable: false, isPrepaid: false })).not.toContain(
    "1.000",
  );
});
