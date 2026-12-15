import { defineConfig } from "vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import tsConfigPaths from "vite-tsconfig-paths";
import { nitro } from "nitro/vite";

// Magnet runs as a plain Node server (Nitro "node-server" preset), same as HRIS.
// Output: .output/server/index.mjs (npm start). Web port 4100 (3000 is used by other tools on the dev Mac).
export default defineConfig({
  server: { port: Number(process.env.PORT ?? 4100), strictPort: true },
  resolve: { dedupe: ["react", "react-dom", "@tanstack/react-router", "@tanstack/react-query"] },
  ssr: { external: ["postgres"] },
  plugins: [
    tsConfigPaths({ projects: ["./tsconfig.json"] }),
    tailwindcss(),
    tanstackStart(),
    nitro({
      preset: process.env.NITRO_PRESET ?? "node-server",
      compressPublicAssets: { gzip: true, brotli: true },
    }),
    viteReact(),
  ],
});
