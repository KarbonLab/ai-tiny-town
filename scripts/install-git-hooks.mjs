import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const hookMarker = 'AI Tiny Town optional pre-commit hook';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sourceHook = resolve(root, 'scripts/git-hooks/pre-commit');

function git(args) {
    const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
    if (result.error) {
        throw new Error(`Git is required to install the optional hook: ${result.error.message}`);
    }
    if (result.status !== 0) {
        throw new Error((result.stderr || '').trim() || `git ${args.join(' ')} failed`);
    }
    return result.stdout.trim();
}

function main() {
    const gitDir = resolve(root, git(['rev-parse', '--git-dir']));
    const hooksDir = resolve(gitDir, 'hooks');
    const targetHook = resolve(hooksDir, 'pre-commit');
    const source = readFileSync(sourceHook, 'utf8').replaceAll('\r\n', '\n');

    mkdirSync(hooksDir, { recursive: true });

    if (existsSync(targetHook)) {
        const existing = readFileSync(targetHook, 'utf8');
        if (!existing.includes(hookMarker)) {
            console.error('A pre-commit hook already exists and was left unchanged.');
            console.error('Remove or rename the existing hook, then run npm run hooks:install again.');
            process.exitCode = 1;
            return;
        }
    }

    writeFileSync(targetHook, source);
    try {
        chmodSync(targetHook, 0o755);
    } catch {
        // Windows checkouts may not support POSIX permission bits.
    }

    console.log('Installed the optional pre-commit hook for this repository.');
    console.log('The hook runs staged repository validation and does not push.');
}

try {
    main();
} catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
}
