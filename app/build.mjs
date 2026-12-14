// Builds app/dist for app.mintsight.fun: the app's own files (public/) plus the
// extension's data code it runs in the page (src/bg, src/shared), the fonts and the
// launchpad icons. No bundler, no dependencies: plain ES modules, copied as they are.
// Run: node app/build.mjs (from anywhere).
import { cpSync, rmSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const dist = join(here, "dist");

// The extension modules the app uses, and those they import. Nothing that keeps keys
// (burner.js) or talks to X (src/content) is copied.
const BG = ["analyze", "bundles", "coingecko", "curves", "dbc", "jupiter", "launches", "launchtools", "lookalike", "metadata", "proxy", "rugcheck", "siteage", "solana", "tags"];
const SHARED = ["defaults", "referrals", "appsync"];

rmSync(dist, { recursive: true, force: true });
mkdirSync(join(dist, "mintsight", "bg"), { recursive: true });
mkdirSync(join(dist, "mintsight", "shared"), { recursive: true });
cpSync(join(here, "public"), dist, { recursive: true });
for (const f of BG) cpSync(join(root, "src", "bg", `${f}.js`), join(dist, "mintsight", "bg", `${f}.js`));
for (const f of SHARED) cpSync(join(root, "src", "shared", `${f}.js`), join(dist, "mintsight", "shared", `${f}.js`));
cpSync(join(root, "fonts"), join(dist, "fonts"), { recursive: true });
cpSync(join(root, "icons", "launchpads"), join(dist, "icons", "launchpads"), { recursive: true });
cpSync(join(root, "icons", "mark-app-icon.svg"), join(dist, "mark.svg"));
console.log(`built ${dist}`);
