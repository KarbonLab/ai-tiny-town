import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const validatorPath = resolve(repoRoot, 'scripts/validate-repository.mjs');
const fixtures = [];

function git(root, args) {
    const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
    if (result.status !== 0) {
        throw new Error(result.stderr || `git ${args.join(' ')} failed`);
    }
    return result.stdout;
}

function write(root, relativePath, contents) {
    const fullPath = join(root, relativePath);
    mkdirSync(dirname(fullPath), { recursive: true });
    writeFileSync(fullPath, contents);
}

function sha256(contents) {
    return createHash('sha256').update(contents).digest('hex');
}

function runValidator(root, staged = false) {
    const args = [validatorPath, '--root', root];
    if (staged) args.push('--staged');
    return spawnSync(process.execPath, args, { encoding: 'utf8' });
}

function createApprovedFixture() {
    const root = mkdtempSync(join(tmpdir(), 'ai-tiny-town-validate-'));
    fixtures.push(root);
    git(root, ['init']);

    const artwork = 'approved-artwork-bytes';
    write(root, '.gitignore', '.env\nai-town.config.json\ndocs/LLM_INFRASTRUCTURE.md\n');
    write(root, 'README.md', '# Fixture\n');
    write(root, '.env.example', 'OLLAMA_BASE_URL=http://127.0.0.1:11434\n');
    write(root, 'ai-town.config.example.json', '{\n  "ollamaBaseUrl": "http://127.0.0.1:11434"\n}\n');
    write(root, 'public/assets/village/LICENSE.txt', artwork);
    write(root, 'docs/approved-artwork.json', `${JSON.stringify({
        release: 'v0.1.0',
        algorithm: 'sha256',
        attribution: 'Art by TheTogi',
        files: [
            {
                path: 'public/assets/village/LICENSE.txt',
                sha256: sha256(artwork),
            },
        ],
    }, null, 2)}\n`);

    git(root, ['add', '.gitignore', 'README.md', '.env.example', 'ai-town.config.example.json', 'public/assets/village/LICENSE.txt', 'docs/approved-artwork.json']);
    return root;
}

afterEach(() => {
    while (fixtures.length > 0) {
        const root = fixtures.pop();
        if (root) rmSync(root, { recursive: true, force: true });
    }
});

describe('repository validator', () => {
    it('accepts the current public repository', () => {
        const result = runValidator(repoRoot);
        expect(result.status, result.stderr).toBe(0);
    });

    it('accepts a clean approved fixture repository', () => {
        const root = createApprovedFixture();
        const result = runValidator(root);
        expect(result.status, result.stderr).toBe(0);
        expect(result.stdout).toContain('passed publication validation');
    });

    it('rejects a force-added ignored private file', () => {
        const root = createApprovedFixture();
        write(root, '.env', 'OLLAMA_MODEL=qwen2.5:3b\n');
        git(root, ['add', '-f', '.env']);

        const result = runValidator(root, true);
        expect(result.status).toBe(1);
        expect(result.stderr).toContain('.env');
        expect(result.stderr).not.toContain('OLLAMA_MODEL=qwen2.5:3b');
    });

    it('rejects unauthorized artwork', () => {
        const root = createApprovedFixture();
        write(root, 'public/assets/village/extra_sprite.png', 'not-approved');
        git(root, ['add', 'public/assets/village/extra_sprite.png']);

        const result = runValidator(root);
        expect(result.status).toBe(1);
        expect(result.stderr).toContain('unauthorized artwork file');
        expect(result.stderr).toContain('public/assets/village/extra_sprite.png');
    });

    it('rejects modified approved artwork', () => {
        const root = createApprovedFixture();
        write(root, 'public/assets/village/LICENSE.txt', 'changed-artwork-bytes');
        git(root, ['add', 'public/assets/village/LICENSE.txt']);

        const result = runValidator(root);
        expect(result.status).toBe(1);
        expect(result.stderr).toContain('approved artwork hash mismatch');
    });

    it('rejects missing required artwork', () => {
        const root = createApprovedFixture();
        git(root, ['rm', '--cached', 'public/assets/village/LICENSE.txt']);
        rmSync(join(root, 'public/assets/village/LICENSE.txt'));

        const result = runValidator(root);
        expect(result.status).toBe(1);
        expect(result.stderr).toContain('required artwork file is missing');
    });

    it('rejects a private infrastructure document', () => {
        const root = createApprovedFixture();
        write(root, 'docs/LLM_INFRASTRUCTURE.md', 'internal host notes\n');
        git(root, ['add', '-f', 'docs/LLM_INFRASTRUCTURE.md']);

        const result = runValidator(root, true);
        expect(result.status).toBe(1);
        expect(result.stderr).toContain('docs/LLM_INFRASTRUCTURE.md');
        expect(result.stderr).not.toContain('internal host notes');
    });

    it('rejects credential-like content without printing it', () => {
        const root = createApprovedFixture();
        const marker = ['-----', 'BEGIN PRIVATE KEY', '-----'].join('');
        write(root, 'notes.txt', `${marker}\nplaceholder\n`);
        git(root, ['add', 'notes.txt']);

        const result = runValidator(root);
        expect(result.status).toBe(1);
        expect(result.stderr).toContain('notes.txt');
        expect(result.stderr).toContain('private key material');
        expect(result.stderr).not.toContain(marker);
        expect(result.stderr).not.toContain('placeholder');
    });

    it('accepts legitimate example configuration', () => {
        const root = createApprovedFixture();
        const result = runValidator(root);
        expect(result.status, result.stderr).toBe(0);
        expect(result.stderr).not.toContain('.env.example');
        expect(result.stderr).not.toContain('ai-town.config.example.json');
    });

    it('inspects staged content when it differs from the working tree', () => {
        const root = createApprovedFixture();
        write(root, 'README.md', '# Dirty working tree\n');

        const stagedClean = runValidator(root, true);
        expect(stagedClean.status, stagedClean.stderr).toBe(0);

        const workingTree = runValidator(root, false);
        expect(workingTree.status, workingTree.stderr).toBe(0);

        const marker = ['-----', 'BEGIN PRIVATE KEY', '-----'].join('');
        write(root, 'README.md', `${marker}\n`);
        git(root, ['add', 'README.md']);
        write(root, 'README.md', '# Restored working tree\n');

        const stagedDirty = runValidator(root, true);
        expect(stagedDirty.status).toBe(1);
        expect(stagedDirty.stderr).toContain('README.md');
        expect(stagedDirty.stderr).not.toContain(marker);

        const restoredWorkingTree = runValidator(root, false);
        expect(restoredWorkingTree.status, restoredWorkingTree.stderr).toBe(0);
    });
});
