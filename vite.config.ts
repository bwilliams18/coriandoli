import { defineConfig } from 'vitest/config';

export default defineConfig({
  build: {
    target: 'es2022',
    lib: {
      entry: {
        coriandoli: 'src/index.ts',
        react: 'src/react.ts',
        element: 'src/element.ts',
        auto: 'src/auto.ts',
      },
      formats: ['es'],
    },
    rollupOptions: { external: ['react'] },
    emptyOutDir: true,
  },
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
  },
});
