import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { build, defineConfig, type Plugin } from "vite";
import { viteStaticCopy } from "vite-plugin-static-copy";
import {
  type Brand,
  brandFromEnv,
  brandLocaleMessages,
  brandManifest,
  brandText,
} from "./src/brand/brands.ts";

/**
 * Brandet bages ind ved build: EXT_BRAND=timetrack (standard) eller timewren
 * (src/brand/brands.ts). __EXT_BRAND__ læses af src/brand/index.ts.
 */
function brandDefine(brand: Brand) {
  return { __EXT_BRAND__: JSON.stringify(brand.id) };
}

/**
 * Katalogerne i src/i18n/messages kalder produktet "TimeTrack". Andre brands
 * får deres eget navn ved build, så TimeTrack-bygget er uændret.
 */
function brandCatalogs(brand: Brand): Plugin {
  return {
    name: "extension-brand-catalogs",
    enforce: "pre",
    transform(code, id) {
      if (brand.id === "timetrack") return null;
      if (!/[\\/]src[\\/]i18n[\\/]messages[\\/].+\.json$/.test(id)) return null;
      return { code: brandText(code, brand), map: null };
    },
    // popup.html og newtab.html: <title> og sproget før i18n-laget starter.
    // Titlen oversættes ikke ved kørsel, så den står på brandets standardsprog.
    transformIndexHtml(html) {
      if (brand.id === "timetrack") return html;
      const branded = brandText(html, brand).replace(
        '<html lang="da">',
        `<html lang="${brand.defaultLocale}">`,
      );
      return brand.defaultLocale === "en"
        ? branded.replace("<title>Oversigt - ", "<title>Overview - ")
        : branded;
    },
  };
}

/**
 * manifest.json og _locales/<sprog>/messages.json til brandet. TimeTrack får
 * filerne byte for byte som i kilden.
 */
function brandStaticFiles(brand: Brand, manifestSrc: string): Plugin {
  const emit = (raw: string, branded: (json: never) => unknown) => {
    const parsed = JSON.parse(raw);
    const out = branded(parsed as never);
    return isDeepStrictEqual(out, parsed)
      ? raw
      : `${JSON.stringify(out, null, 2)}\n`;
  };
  return {
    name: "extension-brand-static-files",
    apply: "build",
    generateBundle() {
      this.emitFile({
        type: "asset",
        fileName: "manifest.json",
        source: emit(
          readFileSync(resolve(import.meta.dirname, manifestSrc), "utf8"),
          (m) => brandManifest(m, brand),
        ),
      });
      for (const lang of readdirSync(
        resolve(import.meta.dirname, "_locales"),
      )) {
        const file = `_locales/${lang}/messages.json`;
        this.emitFile({
          type: "asset",
          fileName: file,
          source: emit(
            readFileSync(resolve(import.meta.dirname, file), "utf8"),
            (m) => brandLocaleMessages(m, brand),
          ),
        });
      }
    },
  };
}

/**
 * Content scripts er klassiske scripts og kan ikke importere delte chunks.
 * Gmail-scriptet bygges derfor for sig som én selvstændig IIFE (med sit eget
 * udsnit af i18n-laget: src/i18n/catalog-modules.gmail.ts), efter at
 * hovedbygget er færdigt.
 */
function gmailContentScript(outDir: string, brand: Brand): Plugin {
  return {
    name: "timetrack-gmail-iife",
    apply: "build",
    async closeBundle() {
      await build({
        configFile: false,
        logLevel: "warn",
        // Ellers kopierer Vite hele public/ (også det andet brands ikoner) ind igen.
        publicDir: false,
        // Samme brand som hovedbygget: uden dem fik Gmail-knappen TimeTracks navn.
        define: brandDefine(brand),
        plugins: [brandCatalogs(brand)],
        resolve: {
          alias: [
            // Kun Gmail-scriptets navneområder, ikke hele kataloget i alle sprog.
            {
              find: /^\.\/catalog-modules$/,
              replacement: resolve(
                import.meta.dirname,
                "src/i18n/catalog-modules.gmail.ts",
              ),
            },
            { find: "@", replacement: resolve(import.meta.dirname, "src") },
          ],
        },
        build: {
          outDir,
          emptyOutDir: false,
          sourcemap: false,
          minify: true,
          lib: {
            entry: resolve(import.meta.dirname, "src/content/gmail.ts"),
            formats: ["iife"],
            name: "TimeTrackGmail",
            fileName: () => "gmail.js",
          },
        },
      });
    },
  };
}

export default defineConfig(({ mode }) => {
  const isFirefox = mode === "firefox";
  const brand = brandFromEnv(process.env.EXT_BRAND);
  const outDir = isFirefox ? brand.outDir.firefox : brand.outDir.chrome;

  return {
    define: brandDefine(brand),
    plugins: [
      brandCatalogs(brand),
      tailwindcss(),
      react(),
      gmailContentScript(resolve(import.meta.dirname, outDir), brand),
      brandStaticFiles(
        brand,
        isFirefox ? "manifest.firefox.json" : "manifest.json",
      ),
      viteStaticCopy({
        targets: [
          {
            src: `${brand.iconsDir}/*`,
            dest: "icons",
            rename: { stripBase: true },
          },
        ],
      }),
    ],
    base: "./",
    // public/ rummer kun ikonmapperne; brandets kopieres ovenfor.
    publicDir: false,
    build: {
      outDir,
      emptyOutDir: true,
      sourcemap: false,
      minify: true,
      rolldownOptions: {
        input: {
          popup: resolve(import.meta.dirname, "popup.html"),
          newtab: resolve(import.meta.dirname, "newtab.html"),
          background: resolve(import.meta.dirname, "src/background/index.ts"),
        },
        output: {
          entryFileNames: "[name].js",
          chunkFileNames: "chunks/[name].[hash].js",
          assetFileNames: "assets/[name].[ext]",
        },
      },
    },
    resolve: {
      alias: {
        "@": resolve(import.meta.dirname, "src"),
      },
    },
  };
});
