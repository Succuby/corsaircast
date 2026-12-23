import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig(({ mode }) => mode === "web"
  // The website, copied to bootybay.quest/apps/corsaircast/.
  ? { root: "web", base: "./", plugins: [react()], build: { target: ["chrome109", "safari16", "firefox115"], outDir: "../dist-web", emptyOutDir: true } }
  : { plugins: [react()], build: { target: "chrome120" } });
