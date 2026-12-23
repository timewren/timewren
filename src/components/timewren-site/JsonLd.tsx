import { jsonLdString } from "@/lib/brands/timewren-jsonld";

/** schema.org JSON-LD som <script>; `<` er escapet i jsonLdString. */
export function JsonLd({ data }: { data: object }) {
  return (
    <script
      type="application/ld+json"
      // biome-ignore lint/security/noDangerouslySetInnerHtml: JSON-LD bygget af egne tekster, `<` escapet
      dangerouslySetInnerHTML={{ __html: jsonLdString(data) }}
    />
  );
}
