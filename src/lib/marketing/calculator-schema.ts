import { marketingUrl } from "@/lib/config";

export function calculatorSchema(
  path: string,
  name: string,
  description: string,
) {
  return {
    "@context": "https://schema.org",
    "@type": "WebApplication",
    name,
    url: marketingUrl(path),
    description,
    inLanguage: "da",
    applicationCategory: "BusinessApplication",
    operatingSystem: "Web",
    offers: { "@type": "Offer", price: 0, priceCurrency: "DKK" },
  };
}
