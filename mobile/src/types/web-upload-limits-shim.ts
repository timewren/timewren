// Type-shim: web's upload/limits.ts bruger DOM'ens FormData, som ikke passer med React Natives
// globale FormData. Appen bruger den aldrig (AppRouter-typen trækker den ind via lib/pdf/logo.ts),
// så den erstattes her via `paths` i tsconfig.
export const MAX_INPUT_PIXELS: number = 0;
export const SHARP_INPUT_OPTIONS: { limitInputPixels: number } = { limitInputPixels: MAX_INPUT_PIXELS };
