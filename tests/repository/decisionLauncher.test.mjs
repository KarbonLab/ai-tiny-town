import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const launcher = new URL('../../scripts/ai-town.ps1', import.meta.url);
const repository = new URL('../../', import.meta.url);

it.skipIf(process.platform !== 'win32')('guards Windows launcher reuse and keeps unverified ownership records', () => {
    const script = String.raw`
        $ErrorActionPreference = 'Stop'
        $source = [Console]::In.ReadToEnd()
        $tokens = $null
        $errors = $null
        $ast = [System.Management.Automation.Language.Parser]::ParseInput($source, [ref]$tokens, [ref]$errors)
        if ($errors.Count) { throw $errors[0].Message }
        foreach ($function in $ast.FindAll({param($node) $node -is [System.Management.Automation.Language.FunctionDefinitionAst]}, $false)) {
            . ([scriptblock]::Create($function.Extent.Text))
        }
        $Root = (Get-Location).Path
        $ModelName = 'qwen2.5:3b'
        $OllamaBase = 'http://127.0.0.1:11434'
        $DecisionPort = 8787
        $legacy = [pscustomobject]@{ok=$true; providerId='ollama'; model=$ModelName; ollama='reachable'; ollamaBaseUrl=$OllamaBase}
        if ((Get-DecisionProtocolStatus $legacy) -ne 'legacy') { throw 'Expected legacy' }
        if ((Get-DecisionProtocolStatus $null) -ne 'unreachable') { throw 'Expected unreachable' }
        if ((Get-DecisionProtocolVersion) -ne 2) { throw 'Expected decision protocol 2' }
        $legacy | Add-Member -NotePropertyName protocolVersion -NotePropertyValue 1
        if ((Get-DecisionProtocolStatus $legacy) -ne 'incompatible') { throw 'Expected protocol 1 mismatch' }
        $legacy.protocolVersion = [string](Get-DecisionProtocolVersion)
        if ((Get-DecisionProtocolStatus $legacy) -ne 'invalid') { throw 'Expected invalid type' }
        $legacy.protocolVersion = Get-DecisionProtocolVersion
        $legacy.ollama = 'unreachable'
        if (-not (Test-DecisionSettings $legacy)) { throw 'Expected protocol compatibility while Ollama is unavailable' }
        $legacy.protocolVersion = 1
        function Sync-Owned($state) {}
        function Test-DecisionHealth { return $legacy }
        function Test-PortOpen($port) { throw 'Startup continued past the incompatible health check' }
        try {
            Start-Decisions @{} | Out-Null
            throw 'Reuse of incompatible decision server was allowed'
        } catch {
            if ($_.Exception.Message -notlike 'Decision server outdated*') { throw }
        }
        function Test-OwnedAlive($record) { return $true }
        function Test-OwnedIdentity($record,$need) { return $false }
        function taskkill.exe { throw 'Unverified process would have been terminated' }
        $owned = [ordered]@{decisions=[pscustomobject]@{pid=1;marker='server/main.ts'}}
        if (Stop-RecordedProcess $owned 'decisions' 'server/main.ts' 'Decision server') { throw 'Unverified process was stopped' }
        if (-not $owned.Contains('decisions')) { throw 'Unverified ownership record was lost' }
    `;
    const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
        cwd: repository,
        input: readFileSync(launcher, 'utf8'),
        encoding: 'utf8',
        timeout: 15000
    });
    expect(result.error).toBeUndefined();
    expect(result.status, result.stdout + result.stderr).toBe(0);
});
