import path from "node:path";
import { withSentryConfig } from "@sentry/nextjs/config";
import { createMDX } from "fumadocs-mdx/next";
import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";
import { reactCompilerSettings } from "./src/lib/react-compiler-config";
import {
  buildContentSecurityPolicy,
  originOf,
  PERSONAL_LINK_PATHS,
} from "./src/lib/security-headers";

// Only use standalone output on Linux/CI (Windows has issues with node:inspector filenames containing colons)
const isWindows = process.platform === "win32";

// React Compiler (#1360): annotation mode by default, REACT_COMPILER=infer|off
// to change it. src/lib/react-compiler-config.ts.
const compiler = reactCompilerSettings(process.env);

// next.config redirects run before the middleware and apply to every host, so
// redirects meant for timetrack.dk alone are limited to these hosts.
const timetrackHost: { type: "host"; value: string }[] = [
  { type: "host", value: "(?:(?:www|app)\\.)?timetrack\\.dk" },
];

const contentSecurityPolicy = (scalarApiReference = false) =>
  buildContentSecurityPolicy({
    scalarApiReference,
    isDevelopment: process.env.NODE_ENV === "development",
    marketingOrigin: originOf(
      process.env.NEXT_PUBLIC_MARKETING_URL,
      process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000",
    ),
    umamiCollectOrigin: originOf(process.env.NEXT_PUBLIC_UMAMI_COLLECT_URL, ""),
    umamiOrigin: originOf(process.env.NEXT_PUBLIC_UMAMI_SCRIPT_URL, ""),
  });

const nextConfig: NextConfig = {
  typescript: {
    tsconfigPath:
      process.env.BUILD_PROFILE === "selfhost"
        ? "tsconfig.selfhost.json"
        : "tsconfig.json",
    ignoreBuildErrors: process.env.CI_SKIP_TYPECHECK === "true",
  },

  // Capture even absent values for the build/runtime comparison in runtime-env.ts.
  // Server reads with computed keys still use the running process's environment.
  env: {
    NEXT_PUBLIC_APP_URL: process.env.NEXT_PUBLIC_APP_URL ?? "",
    NEXT_PUBLIC_MARKETING_URL: process.env.NEXT_PUBLIC_MARKETING_URL ?? "",
    NEXT_PUBLIC_BRAND: process.env.NEXT_PUBLIC_BRAND ?? "",
    // Inlined so the guard knows at runtime that the marketing group is not in
    // this build (BUILD_PROFILE=selfhost, #1100).
    BUILD_PROFILE: process.env.BUILD_PROFILE ?? "full",
    NEXT_PUBLIC_DESKTOP_RELEASES_REPO:
      process.env.NEXT_PUBLIC_DESKTOP_RELEASES_REPO ?? "",
  },

  // Enable standalone output for Docker (disabled on Windows due to filename issues)
  output: isWindows ? undefined : "standalone",
  // install.sh serveres fra scripts/, og TimeWren-docs (llms.txt, .md-ruterne
  // og sitemap'en) læser content/docs ved kørsel (src/lib/timewren-docs/
  // content.ts), så filerne skal med i standalone.
  outputFileTracingIncludes: {
    "/timewren-site/install.sh": ["./scripts/install.sh"],
    "/timewren-site/**/*": ["./content/docs/**/*", "./content/guides/**/*"],
  },

  // Kun kode er sider. createMDX (TimeWren-docs) ville ellers også gøre
  // .md/.mdx-filer under src/app til ruter.
  pageExtensions: ["tsx", "ts", "jsx", "js"],

  // Avoid bundling node-only deps that include test assets not compatible with Next build
  // takumi-pdf laster sin WASM-fil fra node_modules ved runtime — må ikke bundles
  serverExternalPackages: [
    "imapflow",
    "pino",
    "thread-stream",
    "takumi-pdf",
    "@takumi-rs/helpers",
    // Køb i appen: node-only (node-fetch, jsrsasign) — loades fra node_modules
    "@apple/app-store-server-library",
  ],

  // Production optimizations
  compiler: {
    removeConsole:
      process.env.NODE_ENV === "production"
        ? { exclude: ["error", "warn"] }
        : false,
  },

  // Image optimization
  images: {
    formats: ["image/avif", "image/webp"],
    minimumCacheTTL: 60,
    remotePatterns: [
      {
        protocol: "https",
        hostname: "**.your-objectstorage.com",
      },
      // OAuth-avatarer (Better-Auth gemmer udbyderens billed-URL i user.image).
      // Bevidst KUN lh3 — et wildcard ville gøre /_next/image til en åben
      // proxy for vilkårligt Google-hostet indhold.
      {
        protocol: "https",
        hostname: "lh3.googleusercontent.com",
      },
      {
        protocol: "https",
        hostname: "avatars.githubusercontent.com",
      },
      {
        protocol: "https",
        hostname: "cdn.discordapp.com",
      },
    ],
  },

  // Compression
  compress: true,

  // Ensure Turbopack uses this repo root (avoid parent lockfile detection)
  turbopack: {
    root: path.resolve(__dirname),
    // BUILD_PROFILE=selfhost (scripts/build.mjs) builds without the marketing
    // and TimeWren route groups, so the one module that loads Cloud marketing
    // pages is replaced by a stand-in that 404s (#1100).
    resolveAlias:
      process.env.BUILD_PROFILE === "selfhost"
        ? {
            "@/lib/instance-marketing-loader":
              "./src/lib/instance-marketing-loader.selfhost.ts",
          }
        : undefined,
  },

  // React strict mode for better development
  reactStrictMode: true,

  reactCompiler: compiler.reactCompiler,
  ...(compiler.rust
    ? { experimental: { turbopackRustReactCompiler: true } }
    : {}),

  // Redirects
  async redirects() {
    return [
      // Sammenlagte dubletsider: én side pr. søgehensigt.
      {
        source: "/konsulent-timeregistrering",
        destination: "/timeregistrering-konsulent",
        permanent: true,
      },
      {
        source: "/dinero-timeregistrering",
        destination: "/dinero",
        permanent: true,
      },
      {
        source: "/timetracking",
        destination: "/time-tracking",
        permanent: true,
      },
      {
        source: "/time-tracking-app",
        destination: "/time-tracking",
        permanent: true,
      },
      {
        source: "/signup",
        destination: "/register",
        permanent: true,
      },
      {
        source: "/sikkerhed",
        destination: "/tillid",
        permanent: true,
      },
      {
        // Kort adresse til AI/MCP-siden; én kanonisk side om emnet (#701).
        source: "/ai",
        destination: "/integrations/ai",
        permanent: true,
      },
      {
        source: "/integrationer/mcp",
        destination: "/integrations/mcp",
        permanent: true,
      },
      // Danske adresser, som folk selv taster (#1311). Siderne bliver på de
      // engelske stier. Kun på timetrack.dk: TimeWren-hosts er uændrede.
      {
        source: "/priser",
        has: timetrackHost,
        destination: "/pricing",
        permanent: true,
      },
      {
        source: "/funktioner",
        has: timetrackHost,
        destination: "/features",
        permanent: true,
      },
      {
        source: "/blog/desktop-app-coming-soon",
        has: timetrackHost,
        destination: "/blog/desktop-app",
        permanent: true,
      },
    ];
  },

  // Remove powered by header
  poweredByHeader: false,

  // Headers for better caching and security
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          {
            key: "X-DNS-Prefetch-Control",
            value: "on",
          },
          {
            key: "X-Frame-Options",
            value: "SAMEORIGIN",
          },
          {
            key: "X-Content-Type-Options",
            value: "nosniff",
          },
          {
            key: "Referrer-Policy",
            // Never the path, also to our own pages: scripts can read it there.
            value: "strict-origin",
          },
          {
            key: "Strict-Transport-Security",
            value: "max-age=31536000; includeSubDomains",
          },
          {
            key: "Permissions-Policy",
            value: "camera=(), microphone=(), geolocation=()",
          },
          {
            key: "Link",
            value: [
              '</.well-known/api-catalog>; rel="api-catalog"',
              '</api/v1/openapi.json>; rel="service-desc"; type="application/json"',
              '</api/v1/docs>; rel="service-doc"',
              '</llms.txt>; rel="describedby"; type="text/plain"',
            ].join(", "),
          },
          {
            key: "Content-Security-Policy",
            value: contentSecurityPolicy(),
          },
        ],
      },
      // Pages opened from a personal link keep this rule even if the one for
      // all pages is relaxed. The last match wins.
      ...PERSONAL_LINK_PATHS.map((source) => ({
        source,
        headers: [{ key: "Referrer-Policy", value: "strict-origin" }],
      })),
      {
        // Next keeps a header that is set here over the one a route sends.
        // Profile pictures are left out: that route sets its own rule, so the
        // browser may keep a picture but never a 404.
        source: "/api/:path((?!users/[^/]+/avatar$).*)",
        headers: [
          {
            key: "Cache-Control",
            value: "no-store, must-revalidate",
          },
        ],
      },
      {
        // The last match wins: only the API docs may load the pinned bundle.
        source: "/api/v1/docs",
        headers: [
          {
            key: "Content-Security-Policy",
            value: contentSecurityPolicy(true),
          },
        ],
      },
      {
        source: "/_next/static/:path*",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=31536000, immutable",
          },
        ],
      },
      {
        source: "/sw.js",
        headers: [
          {
            key: "Cache-Control",
            value: "no-cache, no-store, must-revalidate",
          },
          {
            key: "Content-Type",
            value: "application/javascript; charset=utf-8",
          },
          {
            key: "Service-Worker-Allowed",
            value: "/",
          },
        ],
      },
      {
        source: "/manifest.json",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=3600",
          },
          {
            key: "Content-Type",
            value: "application/manifest+json",
          },
        ],
      },
    ];
  },
};

const withNextIntl = createNextIntlPlugin("./src/i18n/request.ts");

// Fumadocs MDX: kompilerer TimeWren-docs (content/docs) via makroen i
// src/lib/timewren-docs/source.ts. Yderst, så Next venter på dens init.
const withMDX = createMDX();

const isSentryEnabled =
  Boolean(process.env.SENTRY_AUTH_TOKEN) && process.env.SENTRY_DISABLED !== "1";

export default withMDX(
  isSentryEnabled
    ? withSentryConfig(withNextIntl(nextConfig), {
        // For all available options, see:
        // https://github.com/getsentry/sentry-webpack-plugin#options

        sentryUrl: process.env.SENTRY_URL || undefined,
        telemetry: false,
        release: { name: process.env.NEXT_PUBLIC_SENTRY_RELEASE || undefined },
        org: "mahope",
        project: "timetrack",

        // Show the upload messages: this branch only runs with a token, and a
        // failed upload must be visible in the Docker build log (no CI env there).
        silent: false,

        // For all available options, see:
        // https://docs.sentry.io/platforms/javascript/guides/nextjs/manual-setup/

        // Upload a larger set of source maps for prettier stack traces (increases build time)
        widenClientFileUpload: true,

        // Route browser requests to Sentry through a Next.js rewrite to circumvent ad-blockers.
        // This can increase your server load as well as your hosting bill.
        // Note: Check that the configured route will not match with your Next.js middleware, otherwise reporting of client-
        // side errors will fail.
        tunnelRoute: "/monitoring",

        // Sourcemaps configuration
        sourcemaps: {
          deleteSourcemapsAfterUpload: true,
        },

        // Annotate React components so breadcrumbs show their full name. Top-level
        // in v11 (webpack.reactComponentAnnotation is deprecated) and also covers
        // Turbopack builds.
        reactComponentAnnotation: {
          enabled: true,
        },

        // Webpack-specific options
        webpack: {
          // Automatically tree-shake Sentry logger statements to reduce bundle size
          treeshake: {
            removeDebugLogging: true,
          },
          // Enables automatic instrumentation of Vercel Cron Monitors
          automaticVercelMonitors: true,
        },
      })
    : withNextIntl(nextConfig),
);
