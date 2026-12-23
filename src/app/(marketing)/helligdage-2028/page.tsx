import {
  HelligdagePage,
  helligdageMetadata,
} from "@/components/marketing/HelligdagePage";

export const metadata = helligdageMetadata(2028);

export default function HelligdageRoute() {
  return <HelligdagePage year={2028} />;
}
