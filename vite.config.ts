import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { readCompanionBuildManifest } from "./scripts/verify-companion-release.mjs";

/* Strict Content-Security-Policy (docs/app-security.md G2), injected into the
   BUILT index.html only — dev keeps no CSP so Vite's inline react-refresh
   preamble and HMR websockets work. Notes on the choices:
   - script-src 'unsafe-eval': the offline code playground executes user code
     via new Function (src/services/runner.ts) — required, and it does NOT
     allow script-tag injection (XSS) by itself.
   - style-src 'unsafe-inline': inline <style>/style attrs (tailwind + resume
     print window).
   - connect-src https:: user-supplied AI API bases (BYOK) can be any https
     host; ws: is absent because the CSP only ships in the built app (no HMR).
   - worker-src blob: https:: pdfjs uses a bundled ?worker (blob), tesseract
     OCR fetches its worker/wasm from the jsdelivr CDN (https).
   The service worker serves this same index.html offline, so the policy
   travels with the cached shell. */
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-eval' https://checkout.razorpay.com https://cdn.razorpay.com",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  // Permit only the read-only health path on the companion's six loopback ports.
  "connect-src 'self' https: http://localhost:* " + Array.from({ length: 6 }, (_, i) => `http://127.0.0.1:${43110 + i}/health`).join(" "),
  "worker-src 'self' blob: https:",
  "frame-src 'self' https://checkout.razorpay.com https://api.razorpay.com",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'"
].join("; ");

const cspPlugin = {
  name: "inject-csp",
  apply: "build" as const,
  transformIndexHtml(html: string): string {
    const meta = `<meta http-equiv="Content-Security-Policy" content="${CSP}" />`;
    return html.includes("Content-Security-Policy") ? html : html.replace('<meta charset="UTF-8" />', '<meta charset="UTF-8" />\n' + meta);
  }
};

export default defineConfig({
  base: "./",
  plugins: [react(), tailwindcss(), cspPlugin],
  build: {
    rollupOptions: {
      output: {
        /* vite 8 (Rolldown) removed the OBJECT form of manualChunks; the
           function form still works (deprecated alias of rolldownOptions).
           Keep react + react-dom — but NOT react-i18next — in one stable
           vendor chunk. */
        manualChunks(id: string) {
          if (/[\\/]node_modules[\\/]react(-dom)?[\\/]/.test(id)) return "vendor-react";
        },
      },
    },
  },
  server: {
    port: 8137,
    host: "127.0.0.1",
    /* the Freebuff desktop app keeps its own state in .freebuff/; exclude it from the file watcher so it can't trigger HMR reloads */
    watch: { ignored: ["**/.freebuff/**", "**/dist/**", "**/node_modules/**"] }
  },
  preview: { port: 8138, host: "127.0.0.1" },
  test: {
    environment: "jsdom",
    /* vitest 5 flipped the clearMocks default to true (clears mock call history
       before every test). Restore the pre-5 default so this major bump stays
       behavior-neutral across the mock-heavy suite. */
    clearMocks: false,
    setupFiles: ["./src/__tests__/setup.ts"],
    /* hard cap so a hung test (e.g. a network fetch) fails instead of stalling the suite */
    testTimeout: 30_000,
    /* Deno tests for the edge functions run in the deploy pipeline (deno
       test) — vitest must not try to collect them */
    exclude: ["**/node_modules/**", "**/dist/**", "**/supabase/**"],
    include: ["src/**/*.test.ts", "src/**/*.test.tsx"]
  },
  define: (
    () => {
      // capture at module init so we pin the version and commit for this build
      const { execSync } = require("child_process");
      const path = require("path");
      const pkg = require(path.resolve(__dirname, "package.json"));
      let shortCommit = "unknown";
      try {
        shortCommit = execSync("git rev-parse --short HEAD", { cwd: __dirname }).toString().trim();
      } catch (e) {
        // Fallback for isolated deployment layers missing the .git directory
        shortCommit = process.env.WASMER_BUILD_COMMIT || "production";
      }
      const version = `${pkg.version}+${shortCommit}`;
      return {
        "import.meta.env.__APP_WINDOWS_COMPANION_RELEASE": JSON.stringify(JSON.stringify(readCompanionBuildManifest(process.env))),
        "import.meta.env.__APP_VERSION": JSON.stringify(version),
        "import.meta.env.__APP_SHORT_COMMIT": JSON.stringify(shortCommit),
        "import.meta.env.__APP_BUILD_DATE": JSON.stringify(new Date().toISOString()),
        "import.meta.env.__APP_ENVIRONMENT": JSON.stringify("production"),
        "import.meta.env.__APP_STAGING_KEY": JSON.stringify(""),
        "import.meta.env.__APP_STAGING_URL": JSON.stringify(""),
        "import.meta.env.__APP_STAGING": JSON.stringify("")
      };
    }
  )(),
});
