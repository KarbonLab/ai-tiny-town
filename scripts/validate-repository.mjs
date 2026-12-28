import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const defaultRoot = resolve(scriptDir, '..');
const manifestPath = 'docs/approved-artwork.json';
const artworkRoot = 'public/assets/village/';
const allowedMarkdown = new Set([
    'README.md',
    'CHANGELOG.md',
    'CONTRIBUTING.md',
    'docs/ASSETS.md',
    'docs/ROADMAP.md',
    'docs/TILED.md',
]);
const allowedExampleConfig = new Set([
    '.env.example',
    'ai-town.config.example.json',
]);
const forbiddenBasenames = new Set([
    'MASTER_PLAN.md',
    'DEVELOPMENT_POLICY.md',
    'COMMUNITY_FEEDBACK.md',
    'REPOSITORY_REFERENCE.md',
    'LLM_INFRASTRUCTURE.md',
    'ai-town.config.json',
    'ai-town.local.json',
    'ai-town.local.example.json',
]);
const forbiddenDirectoryNames = new Set([
    'handoffs',
    'audits',
    'milestones',
    'agent-transcripts',
    '.agent-transcripts',
    '.cursor',
    '.ai-town',
]);
const binaryExtensions = new Set([
    '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico',
    '.woff', '.woff2', '.ttf', '.otf',
    '.zip', '.gz', '.7z',
]);

function parseArgs(argv) {
    const options = { root: defaultRoot, staged: false, help: false };
    for (let index = 0; index < argv.length; index += 1) {
        const arg = argv[index];
        if (arg === '--staged') options.staged = true;
        else if (arg === '--help' || arg === '-h') options.help = true;
        else if (arg === '--root') {
            const value = argv[index + 1];
            if (!value) throw new Error('Missing value for --root');
            options.root = resolve(value);
            index += 1;
        } else {
            throw new Error(`Unknown argument: ${arg}`);
        }
    }
    return options;
}

function git(root, args, encoding = 'utf8') {
    const result = spawnSync('git', args, {
        cwd: root,
        encoding,
        maxBuffer: 32 * 1024 * 1024,
    });
    if (result.error) {
        throw new Error(`Git is required for repository validation: ${result.error.message}`);
    }
    if (result.status !== 0) {
        const stderr = encoding === 'buffer'
            ? result.stderr.toString('utf8')
            : String(result.stderr || '');
        throw new Error(stderr.trim() || `git ${args.join(' ')} failed`);
    }
    return result.stdout;
}

function toPosix(path) {
    return path.replaceAll('\\', '/');
}

function listCandidateFiles(root, staged) {
    const args = staged
        ? ['ls-files', '-z', '--cached']
        : ['ls-files', '-z', '--cached', '--others', '--exclude-standard'];
    const output = git(root, args);
    return output.split('\0').filter(Boolean).map(toPosix).sort();
}

function readCandidateFile(root, path, staged) {
    if (staged) {
        return git(root, ['show', `:${path}`], 'buffer');
    }
    return readFileSync(resolve(root, path));
}

function sha256(buffer) {
    return createHash('sha256').update(buffer).digest('hex');
}

function artworkDigest(path, buffer) {
    if (path.toLowerCase().endsWith('.png')) return sha256(buffer);
    const normalized = Buffer.from(buffer.toString('utf8').replace(/\r\n/g, '\n'), 'utf8');
    return sha256(normalized);
}

function isBinary(path, buffer) {
    const extension = posix.extname(path).toLowerCase();
    if (binaryExtensions.has(extension)) return true;
    return buffer.includes(0);
}

function addFinding(findings, path, rule) {
    findings.push({ path, rule });
}

function pathSegments(path) {
    return path.split('/').filter(Boolean);
}

function checkForbiddenPath(path, findings) {
    const segments = pathSegments(path);
    const basename = segments.at(-1) ?? path;

    if (forbiddenBasenames.has(basename) || forbiddenBasenames.has(path)) {
        addFinding(findings, path, 'internal or local-only file');
        return;
    }

    if (segments.some((segment) => forbiddenDirectoryNames.has(segment) || segment.endsWith('-private'))) {
        addFinding(findings, path, 'private planning or local workspace path');
        return;
    }

    if (basename.endsWith('.code-workspace')) {
        addFinding(findings, path, 'local Cursor workspace file');
        return;
    }

    if (path === '.env' || (basename.startsWith('.env.') && path !== '.env.example')) {
        addFinding(findings, path, 'local environment configuration');
        return;
    }

    if (basename.endsWith('.pem') || basename.endsWith('.p12') || basename.endsWith('.pfx')
        || basename === 'id_rsa' || basename === 'id_ed25519' || basename === 'id_ecdsa') {
        addFinding(findings, path, 'credential or private-key file');
        return;
    }

    if (basename === 'release-changed-files.txt' || basename === 'release-artwork-manifest.txt'
        || segments.includes('clean-validation')) {
        addFinding(findings, path, 'internal release-validation artifact');
    }
}

function checkDocumentationInputs(path, findings) {
    if (!path.endsWith('.md')) return;
    if (allowedMarkdown.has(path)) return;
    if (path.startsWith('docs/licenses/')) return;
    addFinding(findings, path, 'unexpected documentation input');
}

function credentialNeedles() {
    const begin = ['-----', 'BEGIN'].join('');
    const close = '-----';
    return [
        { rule: 'private key material', pattern: new RegExp(`${begin}(?: [A-Z0-9]+)? PRIVATE KEY${close}`) },
        { rule: 'openssh private key material', pattern: new RegExp(`${begin} OPENSSH PRIVATE KEY${close}`) },
        { rule: 'aws access key id', pattern: /\bAKIA[0-9A-Z]{16}\b/ },
        { rule: 'github personal access token', pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/ },
        { rule: 'github fine-grained token', pattern: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/ },
        { rule: 'slack token', pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/ },
    ];
}

function checkCredentials(path, buffer, findings) {
    if (allowedExampleConfig.has(path)) return;
    if (isBinary(path, buffer)) return;
    const text = buffer.toString('utf8');
    for (const { rule, pattern } of credentialNeedles()) {
        if (pattern.test(text)) {
            addFinding(findings, path, rule);
        }
    }
}

function loadManifest(root, files, staged, findings) {
    if (!files.includes(manifestPath)) {
        addFinding(findings, manifestPath, 'approved artwork manifest is missing');
        return null;
    }

    let parsed;
    try {
        parsed = JSON.parse(readCandidateFile(root, manifestPath, staged).toString('utf8'));
    } catch {
        addFinding(findings, manifestPath, 'approved artwork manifest is not valid JSON');
        return null;
    }

    if (!parsed || parsed.algorithm !== 'sha256' || !Array.isArray(parsed.files)) {
        addFinding(findings, manifestPath, 'approved artwork manifest is incomplete');
        return null;
    }

    const approved = new Map();
    for (const entry of parsed.files) {
        if (!entry || typeof entry.path !== 'string' || typeof entry.sha256 !== 'string') {
            addFinding(findings, manifestPath, 'approved artwork manifest has an invalid entry');
            return null;
        }
        approved.set(toPosix(entry.path), entry.sha256.toLowerCase());
    }
    return approved;
}

function checkArtwork(root, files, staged, findings) {
    const approved = loadManifest(root, files, staged, findings);
    if (!approved) return;

    const presentArtwork = files.filter((path) => path === 'public/assets/village' || path.startsWith(artworkRoot));

    for (const path of presentArtwork) {
        if (!approved.has(path)) {
            addFinding(findings, path, 'unauthorized artwork file');
        }
    }

    for (const [path, expectedHash] of approved) {
        if (!files.includes(path)) {
            addFinding(findings, path, 'required artwork file is missing');
            continue;
        }
        let buffer;
        try {
            buffer = readCandidateFile(root, path, staged);
        } catch {
            addFinding(findings, path, 'required artwork file is missing');
            continue;
        }
        if (artworkDigest(path, buffer) !== expectedHash) {
            addFinding(findings, path, 'approved artwork hash mismatch');
        }
    }
}

export function validateRepository({ root = defaultRoot, staged = false } = {}) {
    const findings = [];
    const files = listCandidateFiles(root, staged);

    for (const path of files) {
        checkForbiddenPath(path, findings);
        checkDocumentationInputs(path, findings);

        let buffer;
        try {
            buffer = readCandidateFile(root, path, staged);
        } catch {
            addFinding(findings, path, 'candidate file could not be read');
            continue;
        }
        checkCredentials(path, buffer, findings);
    }

    checkArtwork(root, files, staged, findings);
    return findings;
}

function printHelp() {
    console.log(`Validate the public repository against publication safeguards.

Usage:
  node scripts/validate-repository.mjs
  node scripts/validate-repository.mjs --staged
  node scripts/validate-repository.mjs --root <path>

Default mode inspects tracked files and untracked files that Git would not ignore.
--staged inspects Git index contents for the proposed commit.
`);
}

function main(argv = process.argv.slice(2)) {
    let options;
    try {
        options = parseArgs(argv);
    } catch (error) {
        console.error(error instanceof Error ? error.message : String(error));
        process.exitCode = 2;
        return;
    }

    if (options.help) {
        printHelp();
        return;
    }

    let findings;
    try {
        findings = validateRepository(options);
    } catch (error) {
        console.error(error instanceof Error ? error.message : String(error));
        process.exitCode = 2;
        return;
    }

    if (findings.length === 0) {
        console.log(options.staged
            ? 'Staged repository contents passed publication validation.'
            : 'Repository contents passed publication validation.');
        return;
    }

    console.error(`Repository validation failed with ${findings.length} finding(s):`);
    for (const finding of findings) {
        console.error(`- ${finding.path}: ${finding.rule}`);
    }
    process.exitCode = 1;
}

const invokedDirectly = Boolean(process.argv[1])
    && resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
if (invokedDirectly) main();
