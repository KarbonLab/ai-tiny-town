import { readFile } from 'node:fs/promises';
import { defineConfig } from 'vite';

export default defineConfig({
    base: './',
    logLevel: 'warning',
    plugins: [{
        name: 'release-license-notices',
        async generateBundle() {
            const notices = [
                ['../LICENSE', 'LICENSE'],
                ['../docs/licenses/PHASER_TEMPLATE_MIT.txt', 'licenses/PHASER_TEMPLATE_MIT.txt'],
                ['../docs/licenses/PHASER_RUNTIME_MIT.txt', 'licenses/PHASER_RUNTIME_MIT.txt']
            ];
            for (const [path, fileName] of notices) {
                const source = await readFile(new URL(path, import.meta.url));
                this.emitFile({ type: 'asset', fileName, source });
            }
        }
    }],
    build: {
        rollupOptions: {
            output: {
                manualChunks: {
                    phaser: ['phaser']
                }
            }
        },
        minify: 'terser',
        terserOptions: {
            compress: {
                passes: 2
            },
            mangle: true,
            format: {
                comments: false
            }
        }
    },
    server: {
        port: 8080
    }
});
