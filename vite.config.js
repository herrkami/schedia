import { resolve } from 'path';
import { defineConfig } from 'vite';

export default defineConfig(({ mode }) => ({
    build: {
        lib: {
            entry: resolve(import.meta.dirname, 'src/index.js'),
            name: 'Gantt',
            fileName: 'frappe-gantt',
        },
        minify: mode !== 'debug',
        sourcemap: mode === 'debug',
        rolldownOptions: {
            output: {
                assetFileNames: 'frappe-gantt[extname]',
                entryFileNames: 'frappe-gantt.[format].js',
            },
        },
    },
    server: { watch: { include: ['dist/*', 'src/*'] } },
}));
