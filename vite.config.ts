import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';

// 宿主用 Blob URL + import() 加载前端，所以必须输出单个 ESM 文件，CSS 内联进 JS。
export default defineConfig({
  // 必须用 classic JSX 运行时，否则加载进宿主后会与宿主的 React 冲突（jsxDEV is not a function）
  plugins: [react({ jsxRuntime: 'classic' })],
  define: {
    'process.env': '{}',
    'process.env.NODE_ENV': '"production"',
  },
  build: {
    lib: {
      entry: path.resolve(__dirname, 'src/frontend/index.tsx'),
      name: 'CloudGithubActionsPlugin',
      formats: ['es'],
      fileName: () => 'frontend.js',
    },
    outDir: 'dist',
    // 后端产物 dist/backend.js 由 esbuild 先生成，这里不能清空目录
    emptyOutDir: false,
    rollupOptions: {
      // React 一并打包，宿主不保证提供
      external: [],
      output: { inlineDynamicImports: true },
    },
    cssCodeSplit: false,
    minify: false,
    sourcemap: false,
  },
});
