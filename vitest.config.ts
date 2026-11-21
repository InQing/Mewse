import { defineConfig } from 'vitest/config';
import path from 'node:path';

/** Vitest 配置：与 Vite 共用 `@` 别名，纯逻辑单测不需要 DOM 环境。 */
export default defineConfig({
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, './src'),
    },
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.{ts,tsx}'],
  },
});
