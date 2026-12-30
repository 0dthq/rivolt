import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import legacy from "@vitejs/plugin-legacy";
import { minify } from "terser";

// On a developer's Mac: stop before building or testing against packages the lockfile does not name (scripts/web-deps.mjs). CI installs its own.
if (process.platform === "darwin" && !process.env.CI) execFileSync(process.execPath, [fileURLToPath(new URL("./scripts/web-deps.mjs", import.meta.url)), "check"], { stdio: "inherit" });

// @protomaps/basemaps is published with a call after every function that only sets the function's name: r(namedFlavor,"namedFlavor"). The bundler
// takes each for a side effect and keeps all five of its colour sets. Marked pure, the ones style.ts doesn't use are left out (it uses DARK and LIGHT).
function basemapsPureNames(): Plugin {
  return {
    name: "basemaps-pure-names",
    transform(code, id) {
      if (!id.includes("/@protomaps/basemaps/dist/esm/index.js")) return;
      const out = code.replace(/\br\(\w+,"\w+"\)/g, "/*#__PURE__*/$&");
      if (!out.includes('/*#__PURE__*/r(C,"namedFlavor")')) this.error("@protomaps/basemaps is built differently now: check basemapsPureNames in vite.config.ts");
      return { code: out, map: null };
    },
  };
}

// react-router's package.json points every import at its development build, with the developer warnings on. It also ships the same code with them
// off, which is what a built app should load. npm run dev keeps the warnings.
function routerProductionBuild(): Plugin {
  const file = (name: string) => fileURLToPath(new URL(`./node_modules/react-router/dist/production/${name}`, import.meta.url));
  return {
    name: "router-production-build",
    apply: "build",
    config: () => ({
      resolve: {
        alias: [
          { find: /^react-router$/, replacement: file("index.mjs") },
          { find: /^react-router\/dom$/, replacement: file("dom-export.mjs") },
        ],
      },
    }),
  };
}

// The map's worker is loaded by its address (src/map/loader.ts), so Vite copies maplibre's file as it is. Minified again it is 3.6 KB (gzip) smaller. It
// is made here and not in the finished build, so that the hash in its name is that of what is served.
function minifiedMapWorker(): Plugin {
  const suffix = "maplibre-gl-worker.mjs?url";
  return {
    name: "minified-map-worker",
    apply: "build",
    enforce: "pre",
    async load(id) {
      if (!id.endsWith(suffix)) return;
      const { code } = await minify(await readFile(id.slice(0, -"?url".length), "utf8"), { module: true, compress: { passes: 2 }, mangle: true });
      if (!code) this.error("the map's worker came out empty");
      const ref = this.emitFile({ type: "asset", name: "maplibre-gl-worker.mjs", source: code });
      return `export default import.meta.ROLLUP_FILE_URL_${ref}`;
    },
  };
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    react(),
    basemapsPureNames(),
    routerProductionBuild(),
    minifiedMapWorker(),
    // Compile modern syntax down to the browserslist floor. Tailwind v4
    // generates @property / color-mix() CSS that needs Safari 16.4+, so the
    // floor is 16.4 (was 15). renderLegacyChunks:false means we ship a single
    // modern bundle; in plugin-legacy v8 that bundle's syntax floor and
    // polyfill set are driven by modernTargets (it owns build.target now),
    // not the vite build.target field.
    //
    // No polyfills: modernPolyfills used to be true, which injects core-js for every feature the floor lacks (Iterator helpers, Set
    // methods, getOrInsert, ArrayBuffer.transfer, JSON.parse source: a 20.8 KB chunk) whether or not any code calls it, and none did.
    // scripts/check-floor-apis.mjs, run after the build in CI, fails when the shipped JS starts using an API newer than the floor.
    legacy({
      modernTargets: ["safari >= 16.4", "ios_saf >= 16.4", "chrome >= 111", "firefox >= 128", "edge >= 111"],
      renderLegacyChunks: false,
    }),
  ],
  resolve: {
    // pmtiles imports fflate only as the gzip fallback for a browser without DecompressionStream (Safari < 16.4, Chrome < 80, Firefox < 113):
    // the floor above has it everywhere, so the fallback is dead weight (7.3 KB gzip). The stub fails loudly if it is ever reached.
    alias: { fflate: fileURLToPath(new URL("./src/lib/fflateStub.ts", import.meta.url)) },
  },
  server: {
    port: 5173,
    proxy: {
      "/api": {
        target: "http://localhost:8080",
        changeOrigin: false,
        ws: true,
        // Swallow benign socket resets from the WebSocket proxy. The
        // browser closing a live-stream tab or the Go backend tearing
        // down its upstream to the machine both surface as ECONNRESET
        // here, which http-proxy otherwise logs as a scary stack trace
        // on every navigation. Any other error still prints.
        configure: (proxy) => {
          proxy.on("error", (err) => {
            const code = (err as NodeJS.ErrnoException).code;
            if (code === "ECONNRESET" || code === "EPIPE") return;
            console.error("[vite proxy]", err.message);
          });
        },
      },
    },
  },
  build: {
    // Everything under assets/ must be Vite's content-hashed output: the
    // server caches assets/<name>-<8-char hash>.<ext> for a year (spa.go,
    // #797). Never put unhashed files there; use web/public instead.
    outDir: "../internal/web/dist",
    emptyOutDir: true,
    sourcemap: false,
  },
});
