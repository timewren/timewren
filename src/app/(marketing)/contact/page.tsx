import { metadata as pageMetadata } from "@/components/instance-pages/ContactPage";

export { default } from "@/components/instance-pages/ContactPage";

export const metadata = {
  ...pageMetadata,
  openGraph: { ...pageMetadata.openGraph, images: ["/opengraph-image"] },
};
