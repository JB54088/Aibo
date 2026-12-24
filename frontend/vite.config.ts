import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  // 相对资源路径：静态部署到任意分享链接子路径下均可加载 JS / CSS / WASM
  base: './',
  plugins: [react()],
  server: {
    port: 5174,
    fs: {
      // 示例模型和前端、Rust 测试共用，开发服务器只需读取这两个目录。
      allow: ['.', '../fixtures'],
    },
  },
  preview: { port: 4174 },
  worker: {
    format: 'es',
  },
});
