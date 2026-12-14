import { defineConfig } from 'vite';
import { builtinModules } from 'node:module';

export default defineConfig(({ mode }) => {
  if (mode === 'main') {
    return {
      build: {
        outDir: 'dist/main',
        emptyOutDir: true,
        minify: false,
        target: 'node20',
        lib: {
          entry: { main: 'src/main/main.ts', preload: 'src/main/preload.ts' },
          formats: ['cjs' as const],
          fileName: (_format: string, name: string) => `${name}.js`
        },
        rollupOptions: {
          external: ['electron', 'ws', ...builtinModules, ...builtinModules.map((m) => `node:${m}`)]
        }
      }
    };
  }
  return {
    base: './',
    server: { port: 5173, strictPort: true },
    build: { outDir: 'dist/renderer', emptyOutDir: true, target: 'chrome130' }
  };
});
