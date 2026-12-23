import { metadata as pageMetadata } from "@/components/instance-pages/DownloadPage";

export { default } from "@/components/instance-pages/DownloadPage";

export const metadata = {
  ...pageMetadata,
  openGraph: { ...pageMetadata.openGraph, images: ["/opengraph-image"] },
};
