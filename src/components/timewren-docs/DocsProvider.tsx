"use client";

import { FrameworkProvider } from "fumadocs-core/framework";
import {
  RootProvider,
  type RootProviderProps,
} from "fumadocs-ui/provider/base";
import Image from "next/image";
import Link from "next/link";
import { useParams, usePathname, useRouter } from "next/navigation";
import { publicDocsPath } from "@/lib/brands/timewren-docs";

/*
 * Fumadocs' RootProvider til Next.js, men med den offentlige sti. Siderne
 * prerenderes på den interne rute (/timewren-site/docs/en/…), så
 * usePathname() ellers giver en anden sti i HTML'en end i browseren
 * (/docs/…). Fumadocs slår siden op i sidetræet med den, og forskellen gav
 * en hydreringsfejl på alle docs-sider (#1469).
 */
function usePublicPathname() {
  return publicDocsPath(usePathname());
}

export function DocsProvider(props: RootProviderProps) {
  return (
    <FrameworkProvider
      usePathname={usePublicPathname}
      useRouter={useRouter}
      useParams={useParams as () => Record<string, string | string[]>}
      Link={Link as React.ComponentProps<typeof FrameworkProvider>["Link"]}
      Image={Image as React.ComponentProps<typeof FrameworkProvider>["Image"]}
    >
      <RootProvider {...props} />
    </FrameworkProvider>
  );
}
