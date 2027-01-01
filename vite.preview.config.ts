/**
 * 仅开发期使用：把设置界面 / 编辑区单独做成一个可预览的页面，方便在普通浏览器里看效果、截图。
 * 正式构建请用 vite.config.ts（只打包 index.html），这个配置不参与发版。
 *
 * 日常开发（带 HMR，改组件 / 样式即时刷新）：
 *   npm run preview:ui
 *   打开 http://localhost:8899/_preview.html?tab=3        （设置 → 页面设置）
 *   打开 http://localhost:8899/_preview.html?view=editor （编辑区 / Ctrl+滚轮缩放）
 *
 * 只想要静态产物截图：
 *   node node_modules/vite/bin/vite.js build --config vite.preview.config.ts
 *   python -m http.server 8899 --directory _preview-dist
 */
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { resolve } from "node:path";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  base: "./",
  build: {
    outDir: "_preview-dist",
    emptyOutDir: true,
    rollupOptions: {
      input: { preview: resolve(__dirname, "_preview.html") },
    },
  },
});
