/**
 * Runs a command with EXT_BRAND set, so the npm scripts also work in cmd.exe
 * on Windows (where `EXT_BRAND=timewren vite build` stops at the assignment).
 *
 *   node scripts/with-brand.mjs timewren vite build --mode firefox
 */
import { spawnSync } from "node:child_process";
import { platform } from "node:process";
import { brandFromEnv } from "./brands.mjs";

const [id, command, ...args] = process.argv.slice(2);
if (!command) {
  console.error("Usage: node scripts/with-brand.mjs <brand> <command> [args…]");
  process.exit(1);
}
const brand = brandFromEnv(id);

const result = spawnSync(command, args, {
  stdio: "inherit",
  // npm puts node_modules/.bin on PATH; on Windows those are .cmd files.
  shell: platform === "win32",
  env: { ...process.env, EXT_BRAND: brand.id },
});
if (result.error) throw result.error;
process.exit(result.status ?? 1);
