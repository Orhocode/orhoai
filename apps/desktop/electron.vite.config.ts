import { defineConfig, externalizeDepsPlugin } from "electron-vite";
import react from "@vitejs/plugin-react";

// Workspace packages are ESM, so they are bundled into the main process instead of externalized.
const bundled = ["@orhoai/adapters", "@orhoai/core", "@orhoai/shared"];

export default defineConfig({
  main: { plugins: [externalizeDepsPlugin({ exclude: bundled })] },
  preload: { plugins: [externalizeDepsPlugin({ exclude: bundled })] },
  renderer: { plugins: [react()] },
});
