import { describe, expect, it } from 'vitest';

const sources = import.meta.glob<string>('../../src/simulation/**/*.ts', {
    query: '?raw',
    import: 'default',
    eager: true
});

const forbidden: Array<[string, RegExp]> = [
    ['Phaser import', /from\s+['"]phaser['"]/],
    ['wall-clock time', /\bDate\b|\bperformance\b/],
    ['timers', /\b(setInterval|setTimeout|requestAnimationFrame)\b/],
    ['unseeded randomness', /\bMath\.random\b/],
    ['browser globals', /\b(window|document|localStorage|navigator)\b/]
];

describe('simulation portability', () => {
    it('finds simulation sources to check', () => {
        expect(Object.keys(sources).length).toBeGreaterThan(0);
    });

    for (const [path, source] of Object.entries(sources)) {
        it.each(forbidden)(`${path} does not use %s`, (_label, pattern) => {
            expect(source).not.toMatch(pattern);
        });
    }
});
