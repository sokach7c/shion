import path from 'node:path';
import babel from '@rolldown/plugin-babel';
import tailwindcss from '@tailwindcss/vite';
import react, { reactCompilerPreset } from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';

export default defineConfig(({ command, mode }) => {
  const env = loadEnv(mode, import.meta.dirname);
  const apiTarget = env.VITE_APP_BASE_API?.trim() || 'http://localhost:29880/api/v1';
  const apiUrl = new URL(apiTarget);
  const apiPath = apiUrl.pathname.replace(/\/+$/, '') || '/api/v1';
  const backendOrigin = apiUrl.origin;

  return {
    base: command === 'build' ? './' : '/',
    build: {
      outDir: mode === 'portal' ? 'dist/portal' : 'dist',
      manifest: mode === 'portal' && 'manifest.json',
      assetsDir: 'assets',
      reportCompressedSize: false,
      rolldownOptions: {
        input: path.resolve(import.meta.dirname, 'index.html'),
        // React Compiler 耗时统计仅用于性能分析；保留其余构建诊断。
        checks: { bundlerTimings: false },
        output: {
          strictExecutionOrder: true,
          codeSplitting: {
            groups: [
              {
                name: 'react-core',
                test: /\/node_modules\/(?:\.pnpm\/[^/]+\/node_modules\/)?(?:react|react-dom|scheduler|react-router)\//,
                priority: 40,
              },
              { name: 'base-ui', test: /\/node_modules\/.*(?:@base-ui|@floating-ui)\//, priority: 30 },
              { name: 'codemirror', test: /\/node_modules\/.*(?:@codemirror|@lezer)\//, priority: 30 },
              {
                name: 'charts-motion',
                test: /\/node_modules\/.*(?:motion|motion-dom|motion-utils|framer-motion)\//,
                priority: 30,
              },
              { name: 'dnd-kit', test: /\/node_modules\/.*@dnd-kit\//, priority: 30 },
              { name: 'vendor', test: /\/node_modules\//, priority: 0 },
            ],
          },
        },
      },
    },
    plugins: [react(), babel({ presets: [reactCompilerPreset()] }), tailwindcss()],
    // 确认框与普通弹窗一起预构建，避免懒加载页面追加依赖时出现不同的上下文实例。
    optimizeDeps: {
      include: ['@base-ui/react/dialog', '@base-ui/react/alert-dialog'],
    },
    // proxy 仅开发服务生效；构建时忽略。保留 Host 供后端 CSRF、Cookie 与订阅域名校验。
    server: {
      host: '0.0.0.0',
      port: 5173,
      proxy: {
        '/api/v1': {
          target: apiTarget,
          rewrite: (pathname) => pathname.replace(/^\/api\/v1/, ''),
          ...(apiPath !== '/api/v1' ? { cookiePathRewrite: { [apiPath]: '/api/v1' } } : {}),
          changeOrigin: false,
          ws: true,
        },
        '/v1': {
          target: backendOrigin,
          changeOrigin: false,
        },
        '/f/': {
          target: backendOrigin,
          changeOrigin: false,
        },
        '/s/': {
          target: backendOrigin,
          changeOrigin: false,
        },
        '/portal': {
          target: backendOrigin,
          changeOrigin: false,
          bypass: (req) => (req.url?.includes('token=') ? undefined : req.url),
        },
      },
    },
    resolve: {
      alias: [
        {
          find: '@',
          replacement: path.resolve(import.meta.dirname, './src'),
        },
      ],
    },
  };
});
