import type { LandingPage } from "./timewren-site";

export const FEATURE_DOCS = [
  { page: "/features/prepaid-hours", slug: "concepts/prepaid-hours" },
  { page: "/features/invoicing", slug: "integrations/einvoice" },
  { page: "/features/invoicing", slug: "concepts/prepaid-hours" },
  { page: "/features/self-hosted", slug: "install/docker-compose" },
  { page: "/features/self-hosted", slug: "operations/backup-restore" },
  { page: "/features/ai", slug: "api/mcp" },
  { page: "/features/ai", slug: "api/rest" },
] as const satisfies readonly { page: LandingPage; slug: string }[];
