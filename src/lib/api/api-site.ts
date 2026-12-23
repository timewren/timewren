import { authBrandForHost } from "@/lib/auth/host-auth";
import { type Brand, getBrand } from "@/lib/brand";
import { appUrlForHost } from "@/lib/brands/app-url";
import { DEFAULT_BRAND_KEY } from "@/lib/brands/registry";
import { getAppUrl, getMarketingUrl } from "@/lib/config";

/** Det site, API'ets og MCP-serverens offentlige dokumenter beskriver. */
export interface ApiSite {
  brand: Brand;
  appUrl: string;
  marketingUrl: string;
}

/**
 * Sitet for en request-host. Uden host-auth-flagene, og på alle hosts der
 * ikke er TimeWrens, er det instansens eget brand og adresser som før.
 */
export function apiSiteForHost(host?: string | null): ApiSite {
  const key = authBrandForHost(host);
  if (key === DEFAULT_BRAND_KEY) {
    return {
      brand: getBrand(),
      appUrl: getAppUrl(),
      marketingUrl: getMarketingUrl(),
    };
  }
  const url = appUrlForHost(host);
  return {
    brand: getBrand(key),
    appUrl: url,
    marketingUrl: url,
  };
}

export function apiSiteForRequest(request?: Request): ApiSite {
  return apiSiteForHost(request?.headers.get("host"));
}
