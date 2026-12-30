# Public Windows launcher for AI Tiny Town.
# Starts and stops only the tunnel, decision server, and Vite process that this script owns.
# Default setup uses Ollama on this machine. SSH is optional.
# It does not stop unrelated Node, SSH, or Ollama processes.
# Ownership records and logs live in .ai-town/public so they stay separate from the personal launcher.

param(
    [Parameter(Mandatory = $true)]
    [ValidateSet('start', 'rules', 'stop', 'status')]
    [string]$Command
)

$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
$StateDir = Join-Path $Root '.ai-town\public'
$StateFile = Join-Path $StateDir 'owned.json'
$ConfigFile = Join-Path $Root 'ai-town.config.json'
$ExampleFile = Join-Path $Root 'ai-town.config.example.json'
$DecisionPort = 8787
$VitePorts = 8080..8090
$PublicConfig = $null
$OllamaBase = 'http://127.0.0.1:11434'
$ModelName = 'qwen2.5:3b'
$TunnelPort = 11435
$TunnelMarker = '-L 127.0.0.1:11435:127.0.0.1:11434'
$AttemptStarted = @{
    tunnel = $false
    decisions = $false
    vite = $false
}

function Write-Step([string]$Text) {
    Write-Host $Text
}

function Write-Fail([string]$Text) {
    Write-Host $Text -ForegroundColor Red
}

function Ensure-StateDir {
    if (-not (Test-Path $StateDir)) {
        New-Item -ItemType Directory -Path $StateDir | Out-Null
    }
}

function Read-Owned {
    if (-not (Test-Path $StateFile)) {
        return [ordered]@{}
    }
    $raw = Get-Content -Raw -Path $StateFile
    if ([string]::IsNullOrWhiteSpace($raw)) {
        return [ordered]@{}
    }
    $parsed = $raw | ConvertFrom-Json
    $owned = [ordered]@{}
    foreach ($name in @('tunnel', 'decisions', 'vite')) {
        if ($parsed.$name) {
            $owned[$name] = $parsed.$name
        }
    }
    return $owned
}

function Save-Owned($Owned) {
    Ensure-StateDir
    $payload = [ordered]@{
        tunnel = $Owned['tunnel']
        decisions = $Owned['decisions']
        vite = $Owned['vite']
    }
    $payload | ConvertTo-Json -Depth 5 | Set-Content -Path $StateFile -Encoding utf8
}

function Get-ProcessInfo([int]$ProcessId) {
    return Get-CimInstance Win32_Process -Filter "ProcessId=$ProcessId" -ErrorAction SilentlyContinue
}

function Get-DescendantIds([int]$RootId) {
    $all = @(Get-CimInstance Win32_Process)
    $ids = New-Object System.Collections.Generic.List[int]
    $queue = New-Object System.Collections.Generic.Queue[int]
    $queue.Enqueue($RootId)
    while ($queue.Count -gt 0) {
        $current = $queue.Dequeue()
        foreach ($proc in $all) {
            if ([int]$proc.ParentProcessId -eq $current -and -not $ids.Contains([int]$proc.ProcessId)) {
                $ids.Add([int]$proc.ProcessId)
                $queue.Enqueue([int]$proc.ProcessId)
            }
        }
    }
    return $ids
}

function Test-PortOpen([int]$Port) {
    $client = New-Object System.Net.Sockets.TcpClient
    try {
        $async = $client.BeginConnect('127.0.0.1', $Port, $null, $null)
        $ok = $async.AsyncWaitHandle.WaitOne(400)
        if (-not $ok) {
            return $false
        }
        $client.EndConnect($async)
        return $true
    } catch {
        return $false
    } finally {
        $client.Close()
    }
}

function Wait-PortClosed([int]$Port, [int]$TimeoutSec = 5) {
    $deadline = (Get-Date).AddSeconds($TimeoutSec)
    while ((Get-Date) -lt $deadline) {
        if (-not (Test-PortOpen $Port)) {
            return $true
        }
        Start-Sleep -Milliseconds 200
    }
    return -not (Test-PortOpen $Port)
}

function Invoke-Json([string]$Url, [int]$TimeoutSec = 5) {
    return Invoke-RestMethod -Uri $Url -Method Get -TimeoutSec $TimeoutSec
}

function Normalize-Url([string]$Url) {
    if ([string]::IsNullOrWhiteSpace($Url)) {
        return ''
    }
    return $Url.Trim().TrimEnd('/')
}

function Resolve-IdentityFile([string]$Path) {
    if ([string]::IsNullOrWhiteSpace($Path)) {
        return ''
    }
    if ([System.IO.Path]::IsPathRooted($Path)) {
        return [System.IO.Path]::GetFullPath($Path)
    }
    return [System.IO.Path]::GetFullPath((Join-Path $Root $Path))
}

function ConvertTo-NativeArgument([string]$Value) {
    if ($null -eq $Value) {
        return '""'
    }
    if ($Value -notmatch '[\s"]') {
        return $Value
    }
    return '"' + ($Value -replace '"', '\"') + '"'
}

function Read-PublicConfig {
    $config = [ordered]@{
        OllamaBaseUrl = 'http://127.0.0.1:11434'
        OllamaModel = 'qwen2.5:3b'
        DecisionPort = 8787
        TunnelEnabled = $false
        TunnelLocalPort = 11435
        TunnelRemotePort = 11434
        SshUser = ''
        SshHost = ''
        SshPort = 22
        IdentityFile = ''
    }
    if (Test-Path $ConfigFile) {
        try {
            $parsed = Get-Content -Raw -Path $ConfigFile | ConvertFrom-Json
        } catch {
            throw "ai-town.config.json could not be parsed. Fix the JSON, or rename the file and copy $ExampleFile."
        }
        if ($parsed.ollamaBaseUrl) { $config.OllamaBaseUrl = [string]$parsed.ollamaBaseUrl }
        if ($parsed.ollamaModel) { $config.OllamaModel = [string]$parsed.ollamaModel }
        if ($parsed.decisionPort) { $config.DecisionPort = [int]$parsed.decisionPort }
        if ($parsed.sshTunnel) {
            $tunnel = $parsed.sshTunnel
            if ($null -ne $tunnel.enabled) {
                if ($tunnel.enabled -isnot [bool]) {
                    throw "sshTunnel.enabled in ai-town.config.json must be the JSON boolean true or false. Values such as `"false`" are not accepted."
                }
                $config.TunnelEnabled = [bool]$tunnel.enabled
            }
            if ($tunnel.localPort) { $config.TunnelLocalPort = [int]$tunnel.localPort }
            if ($tunnel.remoteOllamaPort) { $config.TunnelRemotePort = [int]$tunnel.remoteOllamaPort }
            if ($tunnel.sshUser) { $config.SshUser = [string]$tunnel.sshUser }
            if ($tunnel.sshHost) { $config.SshHost = [string]$tunnel.sshHost }
            if ($tunnel.sshPort) { $config.SshPort = [int]$tunnel.sshPort }
            if ($tunnel.identityFile) { $config.IdentityFile = [string]$tunnel.identityFile }
        }
    }
    if ($config.DecisionPort -ne 8787) {
        throw "This release keeps the decision server on 127.0.0.1:8787 because the Vite proxy is fixed to that port. Leave decisionPort at 8787 in $ExampleFile."
    }
    if ($config.TunnelEnabled) {
        if ([string]::IsNullOrWhiteSpace($config.SshUser) -or [string]::IsNullOrWhiteSpace($config.SshHost)) {
            throw "sshTunnel.enabled is true, but sshUser or sshHost is missing. Copy $ExampleFile to ai-town.config.json and set those values. Do not put a password in that file."
        }
        if ($config.SshUser -eq 'USERNAME' -or $config.SshHost -eq 'HOST' -or $config.SshHost -eq 'JETSON_IP') {
            throw "ai-town.config.json still has the example SSH placeholders. Set the real SSH user and host, or leave sshTunnel.enabled false for local Ollama."
        }
        $config.OllamaBaseUrl = "http://127.0.0.1:$($config.TunnelLocalPort)"
    }
    $config.IdentityFile = Resolve-IdentityFile $config.IdentityFile
    $config.OllamaBaseUrl = Normalize-Url $config.OllamaBaseUrl
    return [pscustomobject]$config
}

function Initialize-PublicConfig {
    $script:PublicConfig = Read-PublicConfig
    $script:OllamaBase = $PublicConfig.OllamaBaseUrl
    $script:ModelName = $PublicConfig.OllamaModel
    $script:TunnelPort = $PublicConfig.TunnelLocalPort
    $script:TunnelMarker = "-L 127.0.0.1:${TunnelPort}:127.0.0.1:$($PublicConfig.TunnelRemotePort)"
}

function Test-Ollama {
    try {
        $version = Invoke-Json "$OllamaBase/api/version" 3
        return [bool]$version.version
    } catch {
        return $false
    }
}

function Test-ModelAvailable {
    $tags = Invoke-Json "$OllamaBase/api/tags" 5
    foreach ($model in @($tags.models)) {
        if ($model.name -eq $ModelName -or $model.model -eq $ModelName) {
            return $true
        }
    }
    return $false
}

function Test-ModelLoaded {
    try {
        $running = Invoke-Json "$OllamaBase/api/ps" 5
        foreach ($model in @($running.models)) {
            if ($model.name -eq $ModelName -or $model.model -eq $ModelName) {
                return $true
            }
        }
        return $false
    } catch {
        return $false
    }
}

function Test-DecisionHealth {
    try {
        $health = Invoke-Json "http://127.0.0.1:$DecisionPort/api/health" 4
        return $health
    } catch {
        return $null
    }
}

function Get-DecisionProtocolVersion {
    $contract = Get-Content -Raw -LiteralPath (Join-Path $Root 'src/shared/decisions.ts')
    if ($contract -notmatch '(?m)^export const DECISION_PROTOCOL_VERSION = ([1-9][0-9]*);\r?$') {
        throw 'Could not read the expected decision protocol version from src/shared/decisions.ts.'
    }
    return [int]$Matches[1]
}

function Get-DecisionProtocolStatus($Health) {
    if ($null -eq $Health) {
        return 'unreachable'
    }
    if ($Health.ok -isnot [bool] -or -not $Health.ok -or $Health.providerId -cne 'ollama' -or
        $Health.model -isnot [string] -or (-not $Health.model) -or
        $Health.ollama -cnotin @('reachable', 'unreachable')) {
        return 'invalid'
    }
    if (-not $Health.PSObject.Properties['protocolVersion']) {
        return 'legacy'
    }
    $version = $Health.protocolVersion
    if (($version -isnot [int] -and $version -isnot [long]) -or $version -lt 1) {
        return 'invalid'
    }
    if ($version -ne (Get-DecisionProtocolVersion)) {
        return 'incompatible'
    }
    return 'compatible'
}

function Get-DecisionRestartHint {
    return 'Decision server outdated - restart required. If this checkout launched it, run stop-ai-town.bat then start-ai-town.bat. For a manually started server, stop its terminal and rerun npm run decisions in this checkout.'
}

function Test-DecisionSettings($Health) {
    $protocol = Get-DecisionProtocolStatus $Health
    if ($protocol -in @('legacy', 'incompatible')) {
        throw (Get-DecisionRestartHint)
    }
    if ($protocol -ne 'compatible') {
        throw 'Decision server health response is invalid or unreachable. Verify the running server before starting another one.'
    }
    $runningModel = [string]$Health.model
    $runningUrl = Normalize-Url ([string]$Health.ollamaBaseUrl)
    if ([string]::IsNullOrWhiteSpace($runningUrl)) {
        throw "The decision server on 127.0.0.1:$DecisionPort did not report its Ollama endpoint. Stop that process, then run start-ai-town.bat again."
    }
    if ($runningModel -ne $ModelName -or $runningUrl -ne $OllamaBase) {
        throw "The decision server on 127.0.0.1:$DecisionPort is using model '$runningModel' at $runningUrl, but this start wants '$ModelName' at $OllamaBase. Run stop-ai-town.bat if this launcher started that server, or stop the other decision server yourself, then start again."
    }
    return $true
}

function Test-LocalPortOpen([int]$Port) {
    foreach ($address in @([System.Net.IPAddress]::Loopback, [System.Net.IPAddress]::IPv6Loopback)) {
        $client = New-Object System.Net.Sockets.TcpClient($address.AddressFamily)
        try {
            $async = $client.BeginConnect($address, $Port, $null, $null)
            if (-not $async.AsyncWaitHandle.WaitOne(120)) {
                continue
            }
            try {
                $client.EndConnect($async)
            } catch {
                continue
            }
            if ($client.Connected) {
                return $true
            }
        } catch {
            continue
        } finally {
            $client.Close()
        }
    }
    return $false
}

function Find-TownVite {
    foreach ($port in $VitePorts) {
        if (-not (Test-LocalPortOpen $port)) {
            continue
        }
        try {
            $response = Invoke-WebRequest -Uri "http://localhost:$port/" -UseBasicParsing -TimeoutSec 2
            if ($response.StatusCode -eq 200 -and $response.Content -like '*AI Tiny Town*') {
                return "http://localhost:$port/"
            }
        } catch {
            continue
        }
    }
    return $null
}

function New-OwnedRecord([System.Diagnostics.Process]$Process, [string]$Marker) {
    $Process.Refresh()
    return [pscustomobject]@{
        pid = $Process.Id
        startTime = $Process.StartTime.ToUniversalTime().ToString('o')
        marker = $Marker
    }
}

function New-TunnelOwnedRecord([System.Diagnostics.Process]$Process) {
    $record = New-OwnedRecord $Process $TunnelMarker
    $record | Add-Member -NotePropertyName sshUser -NotePropertyValue $PublicConfig.SshUser
    $record | Add-Member -NotePropertyName sshHost -NotePropertyValue $PublicConfig.SshHost
    $record | Add-Member -NotePropertyName sshPort -NotePropertyValue $PublicConfig.SshPort
    $record | Add-Member -NotePropertyName localPort -NotePropertyValue $PublicConfig.TunnelLocalPort
    $record | Add-Member -NotePropertyName remotePort -NotePropertyValue $PublicConfig.TunnelRemotePort
    return $record
}

function Get-TunnelCommandLine($Record) {
    if (-not $Record) {
        return ''
    }
    $rootId = [int]$Record.pid
    $ids = @($rootId) + @(Get-DescendantIds $rootId)
    foreach ($id in $ids) {
        $info = Get-ProcessInfo $id
        if ($info -and $info.CommandLine) {
            return [string]$info.CommandLine
        }
    }
    return ''
}

function Get-RecordedTunnelSettings($Record) {
    if (-not $Record) {
        return $null
    }
    $settings = [ordered]@{
        SshUser = [string]$Record.sshUser
        SshHost = [string]$Record.sshHost
        SshPort = 0
        LocalPort = 0
        RemotePort = 0
    }
    if ($Record.sshPort) { $settings.SshPort = [int]$Record.sshPort }
    if ($Record.localPort) { $settings.LocalPort = [int]$Record.localPort }
    if ($Record.remotePort) { $settings.RemotePort = [int]$Record.remotePort }
    $commandLine = Get-TunnelCommandLine $Record
    if ([string]::IsNullOrWhiteSpace($settings.SshUser) -or [string]::IsNullOrWhiteSpace($settings.SshHost)) {
        if ($commandLine -match '([^\s]+@[^\s]+)\s*$') {
            $target = $Matches[1]
            $parts = $target.Split('@')
            if ($parts.Count -ge 2) {
                $settings.SshUser = $parts[0]
                $settings.SshHost = $parts[-1]
            }
        }
    }
    if ($settings.SshPort -le 0 -and $commandLine -match '(?:^|\s)-p\s+(\d+)') {
        $settings.SshPort = [int]$Matches[1]
    }
    if (($settings.LocalPort -le 0 -or $settings.RemotePort -le 0) -and $commandLine -match '-L\s+127\.0\.0\.1:(\d+):127\.0\.0\.1:(\d+)') {
        $settings.LocalPort = [int]$Matches[1]
        $settings.RemotePort = [int]$Matches[2]
    }
    if ([string]::IsNullOrWhiteSpace($settings.SshUser) -or [string]::IsNullOrWhiteSpace($settings.SshHost) -or $settings.LocalPort -le 0 -or $settings.RemotePort -le 0) {
        return $null
    }
    if ($settings.SshPort -le 0) {
        $settings.SshPort = 22
    }
    return [pscustomobject]$settings
}

function Test-TunnelSettingsMatch($Record) {
    $recorded = Get-RecordedTunnelSettings $Record
    if (-not $recorded) {
        return $false
    }
    return (
        $recorded.SshUser -eq $PublicConfig.SshUser -and
        $recorded.SshHost -eq $PublicConfig.SshHost -and
        $recorded.SshPort -eq $PublicConfig.SshPort -and
        $recorded.LocalPort -eq $PublicConfig.TunnelLocalPort -and
        $recorded.RemotePort -eq $PublicConfig.TunnelRemotePort
    )
}

function Assert-OwnedTunnelCompatible($Record) {
    if (-not $Record -or -not (Test-OwnedAlive $Record)) {
        return
    }
    $marker = Get-RecordMarker $Record $TunnelMarker
    if (-not (Test-OwnedIdentity $Record $marker)) {
        throw "Startup was incomplete. The recorded SSH tunnel process $($Record.pid) is still running, but its command line could not be verified. It was left alone, the ownership record was kept, and no replacement tunnel was started. Run stop-ai-town.bat after checking that process, or stop only that verified leftover yourself, then start again."
    }
    if (-not (Test-TunnelSettingsMatch $Record)) {
        $recorded = Get-RecordedTunnelSettings $Record
        $was = if ($recorded) { "$($recorded.SshUser)@$($recorded.SshHost) port $($recorded.SshPort), forward 127.0.0.1:$($recorded.LocalPort) to remote $($recorded.RemotePort)" } else { 'an unreadable SSH destination' }
        throw "The running SSH tunnel is using $was, but this start wants $($PublicConfig.SshUser)@$($PublicConfig.SshHost) port $($PublicConfig.SshPort), forward 127.0.0.1:$($PublicConfig.TunnelLocalPort) to remote $($PublicConfig.TunnelRemotePort). Run stop-ai-town.bat, then start again. This launcher will not reuse a tunnel to a different host or remote port."
    }
}

function Test-OwnedAlive($Record) {
    if (-not $Record) {
        return $false
    }
    $proc = Get-Process -Id ([int]$Record.pid) -ErrorAction SilentlyContinue
    if (-not $proc) {
        return $false
    }
    $started = $proc.StartTime.ToUniversalTime().ToString('o')
    return $started -eq [string]$Record.startTime
}

function Get-RecordMarker($Record, [string]$Fallback) {
    if ($Record -and -not [string]::IsNullOrWhiteSpace([string]$Record.marker)) {
        return [string]$Record.marker
    }
    return $Fallback
}

function Test-OwnedIdentity($Record, [string]$Need) {
    if (-not (Test-OwnedAlive $Record)) {
        return $false
    }
    $rootId = [int]$Record.pid
    $ids = @($rootId) + @(Get-DescendantIds $rootId)
    foreach ($id in $ids) {
        $info = Get-ProcessInfo $id
        if ($info -and $info.CommandLine) {
            $commandLine = $info.CommandLine.Replace('\', '/')
            if ($commandLine -like "*$Need*") {
                return $true
            }
        }
    }
    return $false
}

function Stop-OwnedProcess($Record, [string]$FallbackNeed, [string]$Label) {
    if (-not $Record) {
        Write-Step "$Label was not started by this launcher."
        return 'absent'
    }
    if (-not (Test-OwnedAlive $Record)) {
        Write-Step "$Label is already stopped."
        return 'gone'
    }
    $need = Get-RecordMarker $Record $FallbackNeed
    if (-not (Test-OwnedIdentity $Record $need)) {
        Write-Fail "$Label process $($Record.pid) is running, but its command line is not the one this launcher started. It was left alone."
        return 'left'
    }
    $pidToStop = [int]$Record.pid
    # Console Node and SSH processes ignore a polite taskkill, so an owned tree is stopped forcefully after the identity check.
    & taskkill.exe /PID $pidToStop /T /F 2>&1 | Out-Null
    Start-Sleep -Milliseconds 400
    if (Get-Process -Id $pidToStop -ErrorAction SilentlyContinue) {
        Write-Fail "Could not stop $Label process $pidToStop."
        return 'failed'
    }
    Write-Step "Stopped $Label."
    return 'stopped'
}

function Clear-OwnedName([string]$Name) {
    $owned = Read-Owned
    if ($owned.Contains($Name)) {
        $owned.Remove($Name)
        Save-Owned $owned
    }
}

function Repair-OwnedState {
    $owned = Read-Owned
    $changed = $false
    foreach ($name in @('tunnel', 'decisions', 'vite')) {
        if ($owned[$name] -and -not (Test-OwnedAlive $owned[$name])) {
            $owned.Remove($name)
            $changed = $true
        }
    }
    if ($changed) {
        Save-Owned $owned
    }
    return (Read-Owned)
}

function Sync-Owned($Owned) {
    $fresh = Read-Owned
    foreach ($name in @('tunnel', 'decisions', 'vite')) {
        if ($fresh[$name]) {
            $Owned[$name] = $fresh[$name]
        } elseif ($Owned.Contains($name)) {
            $Owned.Remove($name)
        }
    }
}

function Read-SharedText([string]$Path) {
    if (-not (Test-Path $Path)) {
        return ''
    }
    try {
        $stream = [System.IO.File]::Open($Path, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::ReadWrite)
        try {
            $reader = New-Object System.IO.StreamReader($stream)
            try {
                return $reader.ReadToEnd()
            } finally {
                $reader.Close()
            }
        } finally {
            $stream.Close()
        }
    } catch {
        return [string](Get-Content -Path $Path -Raw -ErrorAction SilentlyContinue)
    }
}

function Remove-LogFiles([string]$LogName) {
    Ensure-StateDir
    foreach ($suffix in @('', '.err')) {
        $path = Join-Path $StateDir ($LogName + $suffix)
        if (-not (Test-Path $path)) {
            continue
        }
        $removed = $false
        for ($attempt = 0; $attempt -lt 10; $attempt++) {
            try {
                Remove-Item -Path $path -Force -ErrorAction Stop
                $removed = $true
                break
            } catch {
                Start-Sleep -Milliseconds 200
            }
        }
        if (-not $removed) {
            throw "Could not replace $path because another process still has it open. If a previous launcher start left its own process running, run stop-ai-town.bat, then start again. This launcher will not stop an unrelated process that is holding the log."
        }
    }
}

function Start-LoggedProcess([string]$FilePath, [string[]]$ArgumentList, [string]$LogName) {
    Remove-LogFiles $LogName
    $log = Join-Path $StateDir $LogName
    $err = Join-Path $StateDir ($LogName + '.err')
    $quoted = @($ArgumentList | ForEach-Object { ConvertTo-NativeArgument $_ })
    return Start-Process -FilePath $FilePath -ArgumentList $quoted -WorkingDirectory $Root -RedirectStandardOutput $log -RedirectStandardError $err -PassThru -WindowStyle Hidden
}

function Wait-Until([scriptblock]$Condition, [int]$TimeoutSec, [System.Diagnostics.Process]$Process) {
    $deadline = (Get-Date).AddSeconds($TimeoutSec)
    while ((Get-Date) -lt $deadline) {
        if (& $Condition) {
            return $true
        }
        if ($Process -and $Process.HasExited) {
            return $false
        }
        Start-Sleep -Milliseconds 400
    }
    return [bool](& $Condition)
}

function Read-LogTail([string]$LogName) {
    $parts = @()
    foreach ($suffix in @('', '.err')) {
        $path = Join-Path $StateDir ($LogName + $suffix)
        $text = Read-SharedText $path
        if ($text) {
            $parts += $text.Trim()
        }
    }
    if ($parts.Count -eq 0) {
        return ''
    }
    $joined = $parts -join "`n"
    if ($joined.Length -gt 800) {
        return $joined.Substring($joined.Length - 800)
    }
    return $joined
}

function Get-SshFailureHint([string]$Detail, [bool]$ProcessExited) {
    $text = "$Detail".ToLowerInvariant()
    $target = "$($PublicConfig.SshUser)@$($PublicConfig.SshHost)"
    if ($text -match 'permission denied' -or $text -match 'no supported authentication' -or $text -match 'authentications that can continue') {
        return "SSH authentication failed for $target. The launcher uses BatchMode and will not prompt for a password. Confirm passwordless key login with: ssh -o BatchMode=yes -p $($PublicConfig.SshPort) $target `"echo SSH_OK`"."
    }
    if ($text -match 'host key verification failed' -or $text -match 'remote host identification has changed' -or $text -match 'offending .* key') {
        return "SSH refused the host key for $target. Connect once with ssh -p $($PublicConfig.SshPort) $target, confirm the fingerprint, then run start-ai-town.bat again."
    }
    if ($text -match 'connection timed out' -or $text -match 'operation timed out' -or $text -match 'no route to host' -or $text -match 'network is unreachable' -or $text -match 'connection refused') {
        return "The remote host $target did not accept SSH. Check that it is on, the address and port in ai-town.config.json are correct, and this machine can reach it."
    }
    if ($text -match 'could not resolve hostname' -or $text -match 'name or service not known' -or $text -match 'nodename nor servname') {
        return "SSH could not resolve $($PublicConfig.SshHost). Check sshHost in ai-town.config.json."
    }
    if ($text -match 'address already in use' -or $text -match 'cannot listen to port' -or $text -match 'forwarding failed') {
        return "SSH could not bind 127.0.0.1:$TunnelPort. Another process is using that port. Stop only that leftover tunnel, or run stop-ai-town.bat if this launcher started it."
    }
    if ($text -match 'identity file .* not accessible' -or $text -match 'no such file or directory') {
        return "SSH could not read the identity file. Check identityFile in ai-town.config.json. Relative paths are resolved from the repository root. Do not commit private keys."
    }
    if ($ProcessExited) {
        return "The SSH tunnel exited before Ollama answered. Check that the remote host is on, the address in ai-town.config.json is correct, and ssh -o BatchMode=yes -p $($PublicConfig.SshPort) $target works in a terminal."
    }
    return "The SSH tunnel started, but Ollama did not answer on 127.0.0.1:$TunnelPort within 20 seconds. Confirm Ollama is listening on 127.0.0.1:$($PublicConfig.TunnelRemotePort) on the remote host, then run start-ai-town.bat again."
}

function Stop-RecordedProcess($Owned, [string]$Name, [string]$FallbackNeed, [string]$Label) {
    $result = Stop-OwnedProcess $Owned[$Name] $FallbackNeed $Label
    if ($result -eq 'stopped' -or $result -eq 'gone' -or $result -eq 'absent') {
        if ($Owned.Contains($Name)) {
            $Owned.Remove($Name)
        }
        return $true
    }
    return $false
}

function Stop-AttemptTunnel {
    $owned = Read-Owned
    if ($AttemptStarted.tunnel -and $owned['tunnel']) {
        $stopped = Stop-RecordedProcess $owned 'tunnel' $TunnelMarker 'SSH tunnel'
        Save-Owned $owned
        if ($stopped) {
            Wait-PortClosed $TunnelPort | Out-Null
        }
    }
}

function Stop-LeftoverOwnedTunnel($Owned) {
    if (-not $Owned['tunnel']) {
        return $Owned
    }
    if (-not (Test-OwnedAlive $Owned['tunnel'])) {
        Clear-OwnedName 'tunnel'
        return (Read-Owned)
    }
    if (Test-Ollama) {
        return $Owned
    }
    $marker = Get-RecordMarker $Owned['tunnel'] $TunnelMarker
    if (-not (Test-OwnedIdentity $Owned['tunnel'] $marker)) {
        throw "Startup recovery was incomplete. The recorded SSH tunnel process $($Owned['tunnel'].pid) is still running, but its command line could not be verified. The ownership record was kept, and no replacement tunnel was started. Run stop-ai-town.bat after checking that process, or stop only that verified leftover yourself, then start again."
    }
    Write-Step "A previous launcher tunnel is still running, but Ollama did not answer. Stopping only that leftover tunnel."
    $result = Stop-OwnedProcess $Owned['tunnel'] $marker 'SSH tunnel'
    if ($result -eq 'stopped' -or $result -eq 'gone') {
        Clear-OwnedName 'tunnel'
        Wait-PortClosed $TunnelPort | Out-Null
        return (Read-Owned)
    }
    throw "Startup recovery was incomplete. The leftover SSH tunnel could not be stopped safely. The ownership record was kept, and no replacement tunnel was started. Run stop-ai-town.bat, then start again."
}

function Undo-FailedStart {
    $owned = Read-Owned
    if ($AttemptStarted.vite -and $owned['vite']) {
        Stop-RecordedProcess $owned 'vite' 'config.dev.mjs' 'Vite' | Out-Null
    }
    if ($AttemptStarted.decisions -and $owned['decisions']) {
        Stop-RecordedProcess $owned 'decisions' 'server/main.ts' 'Decision server' | Out-Null
    }
    Save-Owned $owned
    Stop-AttemptTunnel
}

function Start-Tunnel($Owned) {
    if (-not $PublicConfig.TunnelEnabled) {
        return
    }
    Sync-Owned $Owned
    if ($Owned['tunnel'] -and (Test-OwnedAlive $Owned['tunnel'])) {
        Assert-OwnedTunnelCompatible $Owned['tunnel']
    }
    if (Test-Ollama) {
        Write-Step "SSH tunnel already reaches Ollama on 127.0.0.1:$TunnelPort."
        return
    }
    Stop-LeftoverOwnedTunnel $Owned | Out-Null
    Sync-Owned $Owned
    if ($Owned['tunnel'] -and (Test-OwnedAlive $Owned['tunnel'])) {
        Assert-OwnedTunnelCompatible $Owned['tunnel']
    }
    if (Test-Ollama) {
        Write-Step "SSH tunnel already reaches Ollama on 127.0.0.1:$TunnelPort."
        return
    }
    if (Test-PortOpen $TunnelPort) {
        throw "Port $TunnelPort is open, but Ollama did not answer. Close the process using that port, or fix the existing tunnel, then run start-ai-town.bat again. This launcher will not stop an unrelated process on that port."
    }
    $ssh = Join-Path $env:SystemRoot 'System32\OpenSSH\ssh.exe'
    if (-not (Test-Path $ssh)) {
        throw "OpenSSH client was not found at $ssh."
    }
    $sshArgs = @(
        '-N',
        '-L', "127.0.0.1:${TunnelPort}:127.0.0.1:$($PublicConfig.TunnelRemotePort)",
        '-o', 'ExitOnForwardFailure=yes',
        '-o', 'ConnectTimeout=10',
        '-o', 'BatchMode=yes',
        '-o', 'PreferredAuthentications=publickey',
        '-p', "$($PublicConfig.SshPort)"
    )
    if (-not [string]::IsNullOrWhiteSpace($PublicConfig.IdentityFile)) {
        if (-not (Test-Path $PublicConfig.IdentityFile)) {
            throw "identityFile in ai-town.config.json was not found: $($PublicConfig.IdentityFile)"
        }
        $sshArgs += @('-i', $PublicConfig.IdentityFile, '-o', 'IdentitiesOnly=yes')
    }
    $sshArgs += "$($PublicConfig.SshUser)@$($PublicConfig.SshHost)"
    Write-Step "Starting SSH tunnel to $($PublicConfig.SshUser)@$($PublicConfig.SshHost)..."
    $process = Start-LoggedProcess $ssh $sshArgs 'tunnel.log'
    $Owned['tunnel'] = New-TunnelOwnedRecord $process
    Save-Owned $Owned
    $AttemptStarted.tunnel = $true
    $ready = Wait-Until { Test-Ollama } 20 $process
    if (-not $ready) {
        $detail = Read-LogTail 'tunnel.log'
        $hint = Get-SshFailureHint $detail $process.HasExited
        Stop-AttemptTunnel
        if ($detail) {
            throw "$hint $detail"
        }
        throw $hint
    }
    Write-Step "SSH tunnel is up."
}

function Start-Decisions($Owned) {
    Sync-Owned $Owned
    $health = Test-DecisionHealth
    if ($null -ne $health) {
        Test-DecisionSettings $health | Out-Null
        Write-Step "Decision server is already running on 127.0.0.1:$DecisionPort with model $ModelName at $OllamaBase."
        return $health
    }
    if (Test-PortOpen $DecisionPort) {
        throw "Port $DecisionPort is open, but /api/health did not succeed. Stop that process yourself if it is not the decision server, then try again."
    }
    $npm = Get-Command npm.cmd -ErrorAction SilentlyContinue
    if (-not $npm) {
        throw "npm.cmd was not found on PATH. Install Node.js and open a new terminal."
    }
    Write-Step "Starting npm run decisions..."
    $env:OLLAMA_BASE_URL = $OllamaBase
    $env:OLLAMA_MODEL = $ModelName
    $process = Start-LoggedProcess $npm.Source @('run', 'decisions') 'decisions.log'
    $Owned['decisions'] = New-OwnedRecord $process 'server/main.ts'
    Save-Owned $Owned
    $AttemptStarted.decisions = $true
    $ready = Wait-Until { $null -ne (Test-DecisionHealth) } 20 $process
    if (-not $ready) {
        throw "The decision server did not become healthy. $(Read-LogTail 'decisions.log')"
    }
    $health = Test-DecisionHealth
    Test-DecisionSettings $health | Out-Null
    Write-Step "Decision server is listening on 127.0.0.1:$DecisionPort."
    return $health
}

function Start-Vite($Owned) {
    Sync-Owned $Owned
    $existing = Find-TownVite
    if ($existing) {
        Write-Step "Vite is already running at $existing"
        return $existing
    }
    $npm = Get-Command npm.cmd -ErrorAction SilentlyContinue
    if (-not $npm) {
        throw "npm.cmd was not found on PATH. Install Node.js and open a new terminal."
    }
    Write-Step "Starting npm run dev..."
    $process = Start-LoggedProcess $npm.Source @('run', 'dev') 'vite.log'
    $Owned['vite'] = New-OwnedRecord $process 'config.dev.mjs'
    Save-Owned $Owned
    $AttemptStarted.vite = $true
    $ready = Wait-Until { $null -ne (Find-TownVite) } 30 $process
    if (-not $ready) {
        throw "Vite did not start. $(Read-LogTail 'vite.log')"
    }
    $url = Find-TownVite
    Write-Step "Vite is ready at $url"
    return $url
}

function Open-Game([string]$Url) {
    Write-Step "Opening $Url"
    Start-Process $Url | Out-Null
}

function Invoke-Warmup {
    Write-Step "Warming $ModelName with keep_alive 10m..."
    $body = @{
        model = $ModelName
        prompt = 'Reply with the single word ready.'
        stream = $false
        keep_alive = '10m'
        options = @{
            num_predict = 8
            num_ctx = 4096
        }
    } | ConvertTo-Json -Depth 4
    $started = Get-Date
    try {
        $reply = Invoke-RestMethod -Uri "$OllamaBase/api/generate" -Method Post -Body $body -ContentType 'application/json' -TimeoutSec 90
    } catch {
        throw "Model warmup failed. $($_.Exception.Message)"
    }
    if (-not $reply.done) {
        throw "Model warmup did not finish."
    }
    $ms = [int]((Get-Date) - $started).TotalMilliseconds
    Write-Step "Model warmup finished in $ms ms."
}

function Invoke-Start {
    Initialize-PublicConfig
    Write-Step "AI Tiny Town full startup"
    Write-Step "Repository: $Root"
    Write-Step "Ollama endpoint: $OllamaBase"
    Write-Step "Ollama model: $ModelName"
    $owned = Repair-OwnedState

    $existingHealth = Test-DecisionHealth
    if ($null -ne $existingHealth) {
        Test-DecisionSettings $existingHealth | Out-Null
    }

    Write-Step "[1/6] Checking Ollama..."
    Start-Tunnel $owned
    if (-not (Test-Ollama)) {
        if ($PublicConfig.TunnelEnabled) {
            throw "Ollama did not answer at $OllamaBase. Check the SSH tunnel and the remote Ollama service."
        }
        throw "Ollama did not answer at $OllamaBase. Install Ollama, start it, and pull $ModelName. Local Ollama is the default. SSH is optional."
    }
    $version = Invoke-Json "$OllamaBase/api/version" 5
    Write-Step "Ollama $($version.version) answered at $OllamaBase."

    Write-Step "[2/6] Checking that $ModelName is available..."
    if (-not (Test-ModelAvailable)) {
        throw "$ModelName is not in the Ollama model list. Run: ollama pull $ModelName"
    }
    Write-Step "$ModelName is available."

    Write-Step "[3/6] Warming the model..."
    Invoke-Warmup
    if (Test-ModelLoaded) {
        Write-Step "$ModelName is loaded."
    } else {
        Write-Step "$ModelName answered, but /api/ps does not list it yet."
    }

    Write-Step "[4/6] Starting the decision server..."
    $health = Start-Decisions $owned
    if (-not $health -or $health.ollama -ne 'reachable') {
        throw "Decision server health did not report Ollama reachable. Start Ollama, then run start-ai-town.bat again."
    }
    Write-Step "Decision server health: model $($health.model), Ollama $($health.ollama)."

    Write-Step "[5/6] Starting Vite..."
    $url = Start-Vite $owned

    Write-Step "[6/6] Opening the game..."
    Open-Game $url
    Write-Step "Startup finished. Use stop-ai-town.bat to stop only the processes this launcher started."
}

function Invoke-Rules {
    Write-Step "AI Tiny Town rules-only startup"
    Write-Step "Repository: $Root"
    Write-Step "Ollama, the SSH tunnel, and the decision server are not required."
    $owned = Repair-OwnedState
    $url = Start-Vite $owned
    Open-Game $url
    Write-Step "Rules mode is the default. Startup finished."
}

function Invoke-Stop {
    Write-Step "Stopping processes started by the public AI Tiny Town launcher"
    $owned = Read-Owned
    if ($owned.Count -eq 0) {
        Write-Step "No public launcher-owned processes are recorded. Nothing was stopped."
        return
    }
    $complete = $true
    if (-not (Stop-RecordedProcess $owned 'vite' 'config.dev.mjs' 'Vite')) {
        $complete = $false
    }
    if (-not (Stop-RecordedProcess $owned 'decisions' 'server/main.ts' 'Decision server')) {
        $complete = $false
    }
    if (-not (Stop-RecordedProcess $owned 'tunnel' $TunnelMarker 'SSH tunnel')) {
        $complete = $false
    }
    Save-Owned $owned
    if (-not $complete) {
        throw "Shutdown was incomplete. Live processes that could not be verified were left running, and their ownership records were kept. Unrelated Node, SSH, and Ollama processes were left running."
    }
    Write-Step "Shutdown finished. Unrelated Node, SSH, and Ollama processes were left running."
}

function Invoke-Status {
    Write-Step "AI Tiny Town status"
    try {
        Initialize-PublicConfig
        Write-Step "Ollama endpoint: $OllamaBase"
        $configOk = $true
    } catch {
        Write-Fail "Configuration could not be read: $($_.Exception.Message)"
        $configOk = $false
    }
    if ($configOk) {
        $ollama = Test-Ollama
        if ($PublicConfig.TunnelEnabled) {
            $tunnelOpen = Test-PortOpen $TunnelPort
            if ($ollama) {
                Write-Step "SSH tunnel: up (127.0.0.1:$TunnelPort)"
            } elseif ($tunnelOpen) {
                Write-Step "SSH tunnel: port $TunnelPort is open, but Ollama did not answer"
            } else {
                Write-Step "SSH tunnel: down"
            }
        } else {
            Write-Step "SSH tunnel: not configured"
        }
        if ($ollama) {
            $version = Invoke-Json "$OllamaBase/api/version" 3
            Write-Step "Ollama: available ($($version.version))"
            if (Test-ModelLoaded) {
                Write-Step "Model ${ModelName}: loaded"
            } elseif (Test-ModelAvailable) {
                Write-Step "Model ${ModelName}: available, not loaded"
            } else {
                Write-Step "Model ${ModelName}: not installed"
            }
        } else {
            Write-Step "Ollama: unavailable"
            Write-Step "Model ${ModelName}: unknown"
        }
    }

    $health = Test-DecisionHealth
    $protocol = Get-DecisionProtocolStatus $health
    if ($protocol -eq 'compatible') {
        Write-Step "Decision server: compatible (protocol $($health.protocolVersion), Ollama $($health.ollama), model $($health.model), endpoint $($health.ollamaBaseUrl))"
    } elseif ($protocol -in @('legacy', 'incompatible')) {
        Write-Fail (Get-DecisionRestartHint)
    } elseif ($protocol -eq 'invalid') {
        Write-Fail 'Decision server: invalid health response.'
    } elseif (Test-PortOpen $DecisionPort) {
        Write-Step "Decision server: port $DecisionPort is open, but /api/health failed"
    } else {
        Write-Step "Decision server: down"
    }

    $vite = Find-TownVite
    if ($vite) {
        Write-Step "Vite: up ($vite)"
    } else {
        Write-Step "Vite: down"
    }
}

Set-Location $Root
try {
    switch ($Command) {
        'start' { Invoke-Start }
        'rules' { Invoke-Rules }
        'stop' { Invoke-Stop }
        'status' { Invoke-Status }
    }
    exit 0
} catch {
    $message = $_.Exception.Message
    if ($Command -eq 'start' -or $Command -eq 'rules') {
        try {
            Undo-FailedStart
        } catch {
            Write-Fail "Cleanup after the failed start also failed: $($_.Exception.Message)"
        }
    }
    Write-Fail $message
    exit 1
}
