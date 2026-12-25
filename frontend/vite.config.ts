import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  // 相对资源路径：静态部署到任意分享链接子路径下均可加载 JS / CSS / WASM
  base: './',
  plugins: [
    react(),
    {
      name: 'dentcraft-notices',
      apply: 'build',
      generateBundle() {
        this.emitFile({
          type: 'asset',
          fileName: 'licenses/manifold/LICENSE.txt',
          source: readFileSync(new URL('./node_modules/manifold-3d/LICENSE', import.meta.url)),
        });
        // 静态部署时，随 WASM 分发上游的许可和声明。
        for (const name of ['LICENSE-MIT', 'LICENSE-APACHE', 'NOTICE']) {
          const file = new URL(`../backend/vendor/dentcraft/${name}`, import.meta.url);
          this.emitFile({
            type: 'asset',
            fileName: `licenses/dentcraft/${name}.txt`,
            source: readFileSync(file),
          });
        }
      },
    },
  ],
  server: {
    port: 5174,
    fs: {
      // 示例模型和前端、Rust 测试共用，开发服务器只需读取这两个目录。
      allow: ['.', '../fixtures'],
    },
  },
  preview: { port: 4174, strictPort: true },
  worker: {
    format: 'es',
  },
});
