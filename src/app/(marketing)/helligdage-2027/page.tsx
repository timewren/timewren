import {
  HelligdagePage,
  helligdageMetadata,
} from "@/components/marketing/HelligdagePage";

export const metadata = helligdageMetadata(2027);

export default function HelligdageRoute() {
  return <HelligdagePage year={2027} />;
}
