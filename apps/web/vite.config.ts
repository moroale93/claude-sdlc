import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const SERVER = process.env.FOUNDRY_SERVER ?? "http://127.0.0.1:4317";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      // Sorgenti di shared: niente build preventiva del pacchetto in sviluppo.
      "@foundry/shared": fileURLToPath(
        new URL("../../packages/shared/src/index.ts", import.meta.url),
      ),
    },
  },
  server: {
    host: "127.0.0.1",
    port: Number(process.env.PORT) || 5173,
    proxy: {
      "/api": { target: SERVER, ws: true },
    },
  },
});
