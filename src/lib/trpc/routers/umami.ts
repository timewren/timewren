import { z } from "zod";
import { brandFilterSchema, selectedBrand } from "@/lib/admin/brand-filter";
import { cached } from "@/lib/cache";
import {
  getAggregateStats,
  getCountryBreakdown,
  getDeviceBreakdown,
  getRealtimeVisitors,
  getTopPages,
  getTrafficSources,
  getVisitorTimeseries,
  umamiSitesFor,
} from "@/lib/umami";
import { router, supporterProcedure } from "../trpc";

// Umami analytics don't need to be real-time; cache the API responses
// briefly to avoid hammering the external API on dashboard re-renders.
const UMAMI_TTL = 300; // 5 minutes

const dateRangeSchema = z.enum(["day", "7d", "30d", "6mo", "12mo", "all"]);

/** Every traffic procedure takes the admin brand filter (#1380). */
const brandInput = z.object({ brand: brandFilterSchema });

function siteFor(brand: z.infer<typeof brandFilterSchema>) {
  return umamiSitesFor(selectedBrand(brand));
}

export const umamiRouter = router({
  isConfigured: supporterProcedure
    .input(brandInput.optional())
    .query(({ input }) => {
      return siteFor(input?.brand).length > 0;
    }),

  realtimeVisitors: supporterProcedure
    .input(brandInput.optional())
    .query(async ({ input }) => {
      const siteIds = siteFor(input?.brand);
      if (!siteIds.length) return null;
      return getRealtimeVisitors(siteIds);
    }),

  getAggregateStats: supporterProcedure
    .input(brandInput.extend({ dateRange: dateRangeSchema }))
    .query(async ({ input }) => {
      const siteIds = siteFor(input.brand);
      if (!siteIds.length) return null;
      return cached(
        `umami:aggregate:${siteIds}:${input.dateRange}`,
        UMAMI_TTL,
        () => getAggregateStats(siteIds, input.dateRange),
      );
    }),

  getVisitorTimeseries: supporterProcedure
    .input(brandInput.extend({ dateRange: dateRangeSchema }))
    .query(async ({ input }) => {
      const siteIds = siteFor(input.brand);
      if (!siteIds.length) return null;
      return cached(
        `umami:timeseries:${siteIds}:${input.dateRange}`,
        UMAMI_TTL,
        () => getVisitorTimeseries(siteIds, input.dateRange),
      );
    }),

  getTopPages: supporterProcedure
    .input(
      brandInput.extend({
        dateRange: dateRangeSchema,
        limit: z.number().min(1).max(50).default(10),
      }),
    )
    .query(async ({ input }) => {
      const siteIds = siteFor(input.brand);
      if (!siteIds.length) return null;
      return cached(
        `umami:toppages2:${siteIds}:${input.dateRange}:${input.limit}`,
        UMAMI_TTL,
        () => getTopPages(siteIds, input.dateRange, input.limit),
      );
    }),

  getTrafficSources: supporterProcedure
    .input(
      brandInput.extend({
        dateRange: dateRangeSchema,
        limit: z.number().min(1).max(50).default(10),
      }),
    )
    .query(async ({ input }) => {
      const siteIds = siteFor(input.brand);
      if (!siteIds.length) return null;
      return cached(
        `umami:sources2:${siteIds}:${input.dateRange}:${input.limit}`,
        UMAMI_TTL,
        () => getTrafficSources(siteIds, input.dateRange, input.limit),
      );
    }),

  getDeviceBreakdown: supporterProcedure
    .input(
      brandInput.extend({
        dateRange: dateRangeSchema,
        dimension: z.enum(["device", "browser", "os"]).default("device"),
      }),
    )
    .query(async ({ input }) => {
      const siteIds = siteFor(input.brand);
      if (!siteIds.length) return null;
      return cached(
        `umami:device:${siteIds}:${input.dateRange}:${input.dimension}`,
        UMAMI_TTL,
        () => getDeviceBreakdown(siteIds, input.dateRange, input.dimension),
      );
    }),

  getCountryBreakdown: supporterProcedure
    .input(
      brandInput.extend({
        dateRange: dateRangeSchema,
        limit: z.number().min(1).max(50).default(10),
      }),
    )
    .query(async ({ input }) => {
      const siteIds = siteFor(input.brand);
      if (!siteIds.length) return null;
      return cached(
        `umami:country:${siteIds}:${input.dateRange}:${input.limit}`,
        UMAMI_TTL,
        () => getCountryBreakdown(siteIds, input.dateRange, input.limit),
      );
    }),
});
