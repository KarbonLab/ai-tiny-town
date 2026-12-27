import { defineConfig } from 'vite';

export default defineConfig({
    base: './',
    build: {
        rollupOptions: {
            output: {
                manualChunks: {
                    phaser: ['phaser']
                }
            }
        },
    },
    server: {
        port: 8080,
        proxy: {
            '/api/health': 'http://127.0.0.1:8787',
            '/api/decisions': 'http://127.0.0.1:8787'
        }
    }
});
