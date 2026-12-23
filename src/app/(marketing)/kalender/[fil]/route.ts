import {
  helligdageIcs,
  ICS_YEARS,
  icsYear,
} from "@/lib/marketing/helligdage-ics";

// Kalenderfilerne er bygget på forhånd; alle andre navne giver 404.
export const dynamic = "force-static";
export const dynamicParams = false;

export function generateStaticParams() {
  return ICS_YEARS.map((year) => ({ fil: `helligdage-${year}.ics` }));
}

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ fil: string }> },
) {
  const { fil } = await params;
  const year = icsYear(fil);
  if (!year) return new Response(null, { status: 404 });
  return new Response(helligdageIcs(year), {
    headers: {
      "Content-Type": "text/calendar; charset=utf-8",
      "Content-Disposition": `attachment; filename="${fil}"`,
    },
  });
}
