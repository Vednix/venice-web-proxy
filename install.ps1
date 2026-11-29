<#
  venice-web-proxy installer for Windows 10/11.

  Install (in PowerShell, no administrator needed):
    irm https://raw.githubusercontent.com/Vednix/venice-web-proxy/main/install.ps1 | iex

  Run it again, or open "Venice Web Proxy" from the Start menu, for a menu:
  update, sign in again, change address/port/key, details, log, uninstall.

  With options (from a downloaded copy):
    powershell -ExecutionPolicy Bypass -File install.ps1 -Public -Port 3456
    -Public           other computers may use it (listens on 0.0.0.0, API key)
    -Port N           port (default 3456)
    -ApiKey auto|none|KEY
    -Login            sign in again
    -SkipCheck        install even if Cloudflare blocks this machine
    -NoAutostart      do not start it with Windows
    -Yes              no questions
    -Status | -Logs | -Update | -Uninstall [-Purge]

  ASCII only: Windows PowerShell 5.1 reads a script file without a BOM as ANSI.
#>
[CmdletBinding()]
param(
  [switch]$Public,
  [string]$ListenHost = '',
  [int]$Port = 0,
  [string]$ApiKey = '',
  [switch]$Login,
  [switch]$SkipCheck,
  [switch]$NoAutostart,
  [switch]$Yes,
  [switch]$Status,
  [switch]$Logs,
  [switch]$Update,
  [switch]$Uninstall,
  [switch]$Purge
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'   # Invoke-WebRequest is very slow with the progress bar
try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch {}

$RepoZip = if ($env:VENICE_WEB_REPO_ZIP) { $env:VENICE_WEB_REPO_ZIP } else { 'https://github.com/Vednix/venice-web-proxy/archive/refs/heads/main.zip' }
$InstallDir = if ($env:VENICE_WEB_INSTALL_DIR) { $env:VENICE_WEB_INSTALL_DIR } else { Join-Path $env:LOCALAPPDATA 'venice-web-proxy' }
# the same folder the proxy itself uses (src/lib/env.mjs defaultConfigDir)
$ConfigDir = if ($env:VENICE_WEB_CONFIG_DIR) { $env:VENICE_WEB_CONFIG_DIR } elseif ($env:XDG_CONFIG_HOME) { Join-Path $env:XDG_CONFIG_HOME 'opencode\venice-web' } else { Join-Path $env:USERPROFILE '.config\opencode\venice-web' }
$EnvFile = Join-Path $ConfigDir 'env'
$SessionFile = Join-Path $ConfigDir 'session.json'
$LogFile = Join-Path $ConfigDir 'proxy.log'
$OpenCodeConfig = if ($env:OPENCODE_CONFIG) { $env:OPENCODE_CONFIG } else { Join-Path $env:USERPROFILE '.config\opencode\opencode.json' }
$Launcher = Join-Path $InstallDir 'start-proxy.ps1'
$Shortcut = Join-Path ([Environment]::GetFolderPath('Programs')) 'Venice Web Proxy.lnk'
$StartupLink = Join-Path ([Environment]::GetFolderPath('Startup')) 'Venice Web Proxy.lnk'
$Interactive = -not $Yes

# ------------------------------------------------------------------ helpers

function Say([string]$Text = '') { Write-Host $Text }
function Note([string]$Text) { Write-Host $Text -ForegroundColor Cyan }
function Warn([string]$Text) { Write-Host "warning: $Text" -ForegroundColor Yellow }
function Fail([string]$Text) { throw $Text }

function Ask([string]$Prompt, [string]$Default = '') {
  $answer = Read-Host $Prompt
  if ([string]::IsNullOrWhiteSpace($answer)) { return $Default }
  return $answer.Trim()
}

function AskYesNo([string]$Prompt, [bool]$Default) {
  $hint = if ($Default) { '[Y/n]' } else { '[y/N]' }
  $answer = Read-Host "$Prompt $hint"
  if ([string]::IsNullOrWhiteSpace($answer)) { return $Default }
  return $answer.Trim().ToLower().StartsWith('y')
}

function AskSecret([string]$Prompt) {
  $secure = Read-Host $Prompt -AsSecureString
  $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
  try { return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr).Trim() }
  finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
}

# Runs node without turning its stderr lines into PowerShell errors.
function Invoke-Node {
  param([string[]]$Arguments, [string]$InputText = $null)
  $previous = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    # Out-Host: node's output is shown, not returned along with the exit code
    if ($null -ne $InputText) { $InputText | & $script:NodeExe @Arguments | Out-Host }
    else { & $script:NodeExe @Arguments | Out-Host }
    return $LASTEXITCODE
  } finally { $ErrorActionPreference = $previous }
}

function Test-Loopback([string]$Address) {
  return ($Address -eq 'localhost' -or $Address -eq '::1' -or $Address -eq '[::1]' -or $Address -like '127.*')
}

function Refresh-Path {
  $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
}

function Get-NodeMajor {
  $command = Get-Command node.exe -ErrorAction SilentlyContinue
  if (-not $command) { return 0 }
  $script:NodeExe = $command.Source
  $version = (& $command.Source -v) 2>$null
  if ($version -match '^v(\d+)\.') { return [int]$Matches[1] }
  return 0
}

# ------------------------------------------------------------------ settings file

function Get-Setting([string]$Name) {
  if (-not (Test-Path $EnvFile)) { return '' }
  $value = ''
  foreach ($line in [IO.File]::ReadAllLines($EnvFile)) {
    if ($line -match "^\s*$Name\s*=\s*(.*)$") { $value = $Matches[1].Trim().Trim('"').Trim("'") }
  }
  return $value
}

function Write-Settings([string]$HostValue, [string]$PortValue, [string]$KeyValue) {
  New-Item -ItemType Directory -Force -Path $ConfigDir | Out-Null
  $lines = New-Object System.Collections.Generic.List[string]
  $lines.Add('# venice-web-proxy settings, read by the proxy at start-up.')
  $lines.Add('# install.ps1 rewrites the HOST/PORT/API_KEY lines; other VENICE_WEB_* lines are kept.')
  if (Test-Path $EnvFile) {
    foreach ($line in [IO.File]::ReadAllLines($EnvFile)) {
      if ($line -match '^\s*#') { continue }
      if ($line -match '^\s*VENICE_WEB_(HOST|PORT|API_KEY)\s*=') { continue }
      if ($line.Trim()) { $lines.Add($line) }
    }
  }
  $lines.Add("VENICE_WEB_HOST=$HostValue")
  $lines.Add("VENICE_WEB_PORT=$PortValue")
  if ($KeyValue) { $lines.Add("VENICE_WEB_API_KEY=$KeyValue") }
  [IO.File]::WriteAllLines($EnvFile, $lines, (New-Object Text.UTF8Encoding($false)))
}

function New-ApiKey {
  $bytes = New-Object byte[] 24
  [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  return 'vw-' + ([Convert]::ToBase64String($bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_'))
}

# Settles host, port and key from the options, the settings file and (when
# $AskQuestions) the answers, then writes them.
function Set-Settings([bool]$AskQuestions) {
  $currentHost = Get-Setting 'VENICE_WEB_HOST'
  $currentPort = Get-Setting 'VENICE_WEB_PORT'
  $currentKey = Get-Setting 'VENICE_WEB_API_KEY'
  $script:HostValue = if ($ListenHost) { $ListenHost } elseif ($Public) { '0.0.0.0' } elseif ($currentHost) { $currentHost } else { '127.0.0.1' }
  $script:PortValue = if ($Port -gt 0) { "$Port" } elseif ($currentPort) { $currentPort } else { '3456' }

  if ($AskQuestions -and $Interactive -and -not $ListenHost -and -not $Public) {
    $default = if (Test-Loopback $script:HostValue) { '1' } else { '2' }
    Say ''
    Say 'Who will use the proxy?'
    Say '  1) only this computer'
    Say '  2) other computers too (another PC, a phone, a server running Open WebUI...);'
    Say '     it is then protected by an API key'
    $choice = Ask "Choose [$default]" $default
    if ($choice -eq '2') { if (Test-Loopback $script:HostValue) { $script:HostValue = '0.0.0.0' } } else { $script:HostValue = '127.0.0.1' }
  }
  if ($AskQuestions -and $Interactive -and $Port -le 0) {
    $script:PortValue = Ask "Port [$($script:PortValue)]" $script:PortValue
  }
  $portNumber = 0
  if (-not [int]::TryParse($script:PortValue, [ref]$portNumber) -or $portNumber -lt 1 -or $portNumber -gt 65535) { Fail "not a port: $($script:PortValue)" }

  switch ($ApiKey) {
    'none' { $script:KeyValue = '' }
    'auto' { $script:KeyValue = if ($currentKey) { $currentKey } else { New-ApiKey } }
    '' {
      if (Test-Loopback $script:HostValue) { $script:KeyValue = $currentKey }
      elseif ($currentKey -and $AskQuestions -and $Interactive) {
        $script:KeyValue = if (AskYesNo 'Keep the current API key?' $true) { $currentKey } else { New-ApiKey }
      }
      elseif ($currentKey) { $script:KeyValue = $currentKey }
      else { $script:KeyValue = New-ApiKey }
    }
    default { $script:KeyValue = $ApiKey }
  }
  if (-not (Test-Loopback $script:HostValue) -and -not $script:KeyValue) {
    Warn "listening on $($script:HostValue) without an API key: anyone who reaches port $($script:PortValue) uses your Venice account"
  }
  Write-Settings $script:HostValue $script:PortValue $script:KeyValue
}

# ------------------------------------------------------------------ proxy process and autostart

function Stop-Proxy {
  $proxyPath = Join-Path $InstallDir 'src\proxy.mjs'
  $processes = Get-CimInstance Win32_Process -Filter "Name='node.exe' OR Name='powershell.exe'" -ErrorAction SilentlyContinue
  foreach ($process in $processes) {
    $line = [string]$process.CommandLine
    if ($line -and ($line.Contains($proxyPath) -or $line.Contains($Launcher))) {
      try { Stop-Process -Id $process.ProcessId -Force -ErrorAction SilentlyContinue } catch {}
    }
  }
}

function Write-Launcher {
  # single quotes inside a path (a user name like O'Brien) are doubled for the '...' literals below
  $node = $script:NodeExe.Replace("'", "''")
  $proxy = (Join-Path $InstallDir 'src\proxy.mjs').Replace("'", "''")
  $log = $LogFile.Replace("'", "''")
  $content = @"
# Written by install.ps1: keeps the proxy running, restarts it if it stops.
`$env:VENICE_WEB_LOG_FILE = '$log'
while (`$true) {
  & '$node' '$proxy' *> `$null
  Start-Sleep -Seconds 10
}
"@
  [IO.File]::WriteAllText($Launcher, $content, (New-Object Text.UTF8Encoding($false)))
}

# A shortcut in the user's Startup folder: runs at sign-in, needs no
# administrator, and is easy to see and remove (Task Manager > Startup apps).
function Register-Autostart {
  $shell = New-Object -ComObject WScript.Shell
  $link = $shell.CreateShortcut($StartupLink)
  $link.TargetPath = 'powershell.exe'
  $link.Arguments = "-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$Launcher`""
  $link.WorkingDirectory = $InstallDir
  $link.WindowStyle = 7
  $link.Description = 'Starts the Venice web proxy in the background'
  $link.Save()
}

function Start-Proxy {
  Start-Process -FilePath 'powershell.exe' -WindowStyle Hidden -ArgumentList @('-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-File', "`"$Launcher`"")
}

function Wait-Proxy {
  $address = if ($script:HostValue -eq '0.0.0.0' -or $script:HostValue -eq '::') { '127.0.0.1' } else { $script:HostValue }
  for ($i = 0; $i -lt 15; $i++) {
    try {
      $response = Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 -Uri "http://${address}:$($script:PortValue)/health"
      if ($response.StatusCode -eq 200) { return $true }
    } catch {}
    Start-Sleep -Seconds 1
  }
  return $false
}

function New-StartMenuShortcut {
  $shell = New-Object -ComObject WScript.Shell
  $link = $shell.CreateShortcut($Shortcut)
  $link.TargetPath = 'powershell.exe'
  $link.Arguments = "-NoProfile -ExecutionPolicy Bypass -File `"$(Join-Path $InstallDir 'install.ps1')`""
  $link.WorkingDirectory = $InstallDir
  $link.Description = 'Manage the Venice web proxy: update, sign in, settings, log, uninstall'
  $link.Save()
}

# Windows Firewall asks the first time node listens on the network; a rule
# made here (with one administrator prompt) avoids that and limits it to the port.
function Add-FirewallRule {
  $rule = "Venice Web Proxy (TCP $($script:PortValue))"
  if (Get-NetFirewallRule -DisplayName $rule -ErrorAction SilentlyContinue) { return }
  if ($Interactive -and -not (AskYesNo "Allow other computers through the Windows firewall on port $($script:PortValue)? (asks for administrator approval)" $true)) {
    Say "Windows may ask about it the first time the proxy runs: answer Allow."
    return
  }
  $command = "New-NetFirewallRule -DisplayName '$rule' -Direction Inbound -Protocol TCP -LocalPort $($script:PortValue) -Action Allow -Profile Any | Out-Null"
  try {
    Start-Process powershell.exe -Verb RunAs -Wait -WindowStyle Hidden -ArgumentList @('-NoProfile', '-Command', $command)
    Say "firewall: port $($script:PortValue) open (the API key protects it)"
  } catch {
    Warn "the firewall rule was not added; Windows asks the first time the proxy runs"
  }
}

# ------------------------------------------------------------------ sign in

function Get-Account {
  if (-not (Test-Path $SessionFile)) { return '' }
  try {
    $session = Get-Content -Raw $SessionFile | ConvertFrom-Json
    if ($session.client) { if ($session.email) { return [string]$session.email } else { return 'unknown' } }
  } catch {}
  return ''
}

function Invoke-SignIn {
  Say ''
  Note 'Sign in to venice.ai'
  Say 'The proxy uses your venice.ai login cookie. To copy it, in Chrome or Edge on any'
  Say 'computer where you are signed in to venice.ai:'
  Say '  1. open https://venice.ai and press F12 (developer tools)'
  Say '  2. open the Network tab and press F5 to reload the page'
  Say '  3. type clerk in the filter box and click one of the requests'
  Say '  4. under Headers > Request Headers, find "cookie", right-click its value,'
  Say '     Copy value. It contains __client=...'
  Say '  5. in the same list, copy the value of "user-agent" too'
  Say 'The cookie is your login: paste it only here and never share it.'
  Say ''
  for ($attempt = 1; $attempt -le 3; $attempt++) {
    $cookie = AskSecret 'Paste the cookie (it stays hidden), then Enter'
    if (-not $cookie) { Say 'nothing pasted'; continue }
    $agent = Ask 'Paste the user-agent (or Enter for a recent Chrome on Windows)' ''
    $arguments = @((Join-Path $InstallDir 'src\login.mjs'), '--cookie', '-')
    if ($agent) { $arguments += @('--ua', $agent) }
    $code = Invoke-Node -Arguments $arguments -InputText $cookie
    if ($code -eq 0) { return $true }
    Say 'That did not work. Copy the cookie again from a fresh request and retry.'
  }
  return $false
}

# ------------------------------------------------------------------ report

function Show-Details {
  $hostValue = Get-Setting 'VENICE_WEB_HOST'; if (-not $hostValue) { $hostValue = '127.0.0.1' }
  $portValue = Get-Setting 'VENICE_WEB_PORT'; if (-not $portValue) { $portValue = '3456' }
  $keyValue = Get-Setting 'VENICE_WEB_API_KEY'
  Say ''
  Note 'How to connect'
  if (Test-Loopback $hostValue) {
    Say "  Base URL:  http://127.0.0.1:$portValue/v1   (this computer only)"
  } else {
    Say "  Base URL:  http://<this PC's address>:$portValue/v1"
    $addresses = Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue | Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' }
    foreach ($address in $addresses) { Say "             http://$($address.IPAddress):$portValue/v1   ($($address.InterfaceAlias))" }
  }
  if ($keyValue) { Say "  API key:   $keyValue" } else { Say '  API key:   none needed (type anything if the app insists)' }
  Say '  Models:    for example deepseek-v4-1-flash-uncensored (full list: <base URL>/models)'
  $account = Get-Account
  if ($account) { Say "  Account:   $account" } else { Say '  Account:   NOT signed in yet: open "Venice Web Proxy" in the Start menu, Sign in again' }
  if (-not (Test-Loopback $hostValue)) {
    Say ''
    Say 'Plain HTTP: on a network you do not trust, the key and the chats can be read on the way.'
  }
  Say ''
  Say "Settings: $EnvFile"
  Say "Log:      $LogFile"
  Say 'Manage:   Start menu > Venice Web Proxy (or run this installer again)'
  if ($keyValue -and $Interactive) {
    if (AskYesNo 'Copy the API key to the clipboard?' $true) { Set-Clipboard -Value $keyValue; Say 'API key copied: paste it into your app (Ctrl+V)' }
    else { Say 'not copied' }
  }
}

function Show-Log {
  if (Test-Path $LogFile) { Get-Content $LogFile -Tail 40 } else { Say "no log yet ($LogFile)" }
}

function Remove-Proxy([bool]$RemoveData) {
  Stop-Proxy
  foreach ($link in @($Shortcut, $StartupLink)) { if (Test-Path $link) { Remove-Item $link -Force } }
  if ((Test-Path $OpenCodeConfig) -and (Test-Path (Join-Path $InstallDir 'src\sync.mjs')) -and $script:NodeExe) {
    Invoke-Node -Arguments @((Join-Path $InstallDir 'src\sync.mjs'), '--remove', '--config', $OpenCodeConfig) | Out-Null
  }
  if (Test-Path $InstallDir) { Remove-Item $InstallDir -Recurse -Force }
  if ($RemoveData) {
    if (Test-Path $ConfigDir) { Remove-Item $ConfigDir -Recurse -Force }
    Say "removed $InstallDir and $ConfigDir (sign-in, settings, log)"
  } else {
    Say "removed $InstallDir (sign-in and settings kept in $ConfigDir)"
  }
  Say 'The firewall rule, if one was added, stays: remove "Venice Web Proxy" in Windows Defender Firewall.'
}

# ------------------------------------------------------------------ steps

function Install-Node {
  $major = Get-NodeMajor
  if ($major -ge 22) { return }
  if ($major -gt 0) { Say "Node.js $major is installed; the proxy needs 22 or newer." } else { Say 'The proxy needs Node.js (22 or newer), which is not installed.' }
  $winget = Get-Command winget.exe -ErrorAction SilentlyContinue
  if (-not $winget) { Fail 'install Node.js LTS from https://nodejs.org, then run this installer again' }
  if ($Interactive -and -not (AskYesNo 'Install the current Node.js LTS now with winget?' $true)) { Fail 'Node.js 22 or newer is required' }
  Say 'installing Node.js LTS (this can take a minute; Windows may ask for approval)...'
  & $winget.Source install --exact --id OpenJS.NodeJS.LTS --source winget --accept-source-agreements --accept-package-agreements
  Refresh-Path
  $major = Get-NodeMajor
  if ($major -lt 22) { Fail 'Node.js 22 or newer is still not available; install the LTS from https://nodejs.org and run this again (a new PowerShell window may be needed)' }
  Say "Node.js $major installed"
}

function Get-Source {
  # a local checkout next to this script, unless it is the installed copy itself
  if ($PSCommandPath) {
    $here = Split-Path -Parent $PSCommandPath
    $installed = [IO.Path]::GetFullPath($InstallDir).TrimEnd('\')
    if ((Test-Path (Join-Path $here 'src\proxy.mjs')) -and ([IO.Path]::GetFullPath($here).TrimEnd('\') -ne $installed)) { return $here }
  }
  $temp = Join-Path $env:TEMP ('venice-web-proxy-' + [guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Force -Path $temp | Out-Null
  $script:TempDir = $temp
  $zip = Join-Path $temp 'code.zip'
  Say 'downloading the latest version...'
  Invoke-WebRequest -UseBasicParsing -Uri $RepoZip -OutFile $zip
  Expand-Archive -Path $zip -DestinationPath $temp -Force
  $folder = Get-ChildItem -Path $temp -Directory | Select-Object -First 1
  if (-not $folder -or -not (Test-Path (Join-Path $folder.FullName 'src\proxy.mjs'))) { Fail 'the download does not contain the proxy' }
  return $folder.FullName
}

function Test-Cloudflare([string]$Source) {
  if ($SkipCheck) { return }
  Say 'checking whether Cloudflare lets this computer reach Venice...'
  $code = Invoke-Node -Arguments @((Join-Path $Source 'src\preflight.mjs'))
  if ($code -eq 1) {
    if ($Interactive -and (AskYesNo 'Install anyway?' $false)) { return }
    Fail 'nothing was installed (-SkipCheck installs anyway)'
  }
  if ($code -ne 0) { Say 'the check was inconclusive; continuing' }
}

function Copy-Code([string]$Source) {
  New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
  foreach ($item in @('src', 'packaging', 'docs', 'package.json', 'README.md', 'LICENSE', 'install.ps1', 'install.sh')) {
    $from = Join-Path $Source $item
    if (-not (Test-Path $from)) { continue }
    $to = Join-Path $InstallDir $item
    if (Test-Path $to) { Remove-Item $to -Recurse -Force }
    Copy-Item $from $to -Recurse -Force
  }
  Say "installed the code in $InstallDir"
}

function Invoke-Sync {
  $opencode = Get-Command opencode -ErrorAction SilentlyContinue
  if (-not $opencode -and -not (Test-Path $OpenCodeConfig)) { return }
  Invoke-Node -Arguments @((Join-Path $InstallDir 'src\sync.mjs'), '--config', $OpenCodeConfig) | Out-Null
  Say 'OpenCode: provider venice-web written (restart OpenCode to see it)'
}

function Install-All([bool]$AskQuestions, [bool]$ForceLogin) {
  Install-Node
  if (-not (Get-Command curl.exe -ErrorAction SilentlyContinue)) { Fail 'curl.exe is missing (it ships with Windows 10 1803 and later)' }
  $source = Get-Source
  if ($AskQuestions) { Test-Cloudflare $source }
  Stop-Proxy
  Copy-Code $source
  New-Item -ItemType Directory -Force -Path $ConfigDir | Out-Null
  Set-Settings $AskQuestions

  $signedIn = [bool](Get-Account)
  if ($ForceLogin -or -not $signedIn) {
    if ($Interactive) { $signedIn = Invoke-SignIn } else { Warn 'not signed in: run the installer again without -Yes to paste the cookie' }
  }

  Invoke-Sync
  Write-Launcher
  if ($NoAutostart) { if (Test-Path $StartupLink) { Remove-Item $StartupLink -Force } }
  else { Register-Autostart; Say 'starts in the background when you sign in to Windows' }
  if (-not (Test-Loopback $script:HostValue)) { Add-FirewallRule }
  New-StartMenuShortcut
  Start-Proxy
  if (Wait-Proxy) { Say 'the proxy is running' } else { Warn "the proxy does not answer yet; see the log: $LogFile" }
  Show-Details
}

function Show-Menu {
  $account = Get-Account
  Say ''
  Note "Venice Web Proxy is installed in $InstallDir"
  Say "  account: $(if ($account) { $account } else { 'not signed in' })   address: $(Get-Setting 'VENICE_WEB_HOST'):$(Get-Setting 'VENICE_WEB_PORT')"
  Say ''
  Say '  1) Update to the latest version and restart (keeps the sign-in and the settings)'
  Say '  2) Sign in again'
  Say '  3) Change who can use it (this computer / other computers, port, API key)'
  Say '  4) Show how to connect, and run the checks'
  Say '  5) Show the end of the log'
  Say '  6) Restart the proxy'
  Say '  7) Uninstall'
  Say '  0) Quit'
  switch (Ask 'Choose [4]' '4') {
    '1' { Install-All $false $false }
    '2' { if (Invoke-SignIn) { Stop-Proxy; Start-Proxy; Say "signed in as $(Get-Account)" } }
    '3' {
      Set-Settings $true
      if (-not (Test-Loopback $script:HostValue)) { Add-FirewallRule }
      Invoke-Sync; Stop-Proxy; Start-Proxy; Show-Details
    }
    '4' { Show-Details; Say ''; Invoke-Node -Arguments @((Join-Path $InstallDir 'src\doctor.mjs')) | Out-Null }
    '5' { Show-Log }
    '6' { Stop-Proxy; Start-Proxy; Say 'restarted' }
    '7' {
      if (AskYesNo 'Remove the proxy?' $false) { Remove-Proxy (AskYesNo 'Also delete the sign-in, settings and log?' $false) }
    }
    default { }
  }
}

function Main {
  if ($Uninstall) { Get-NodeMajor | Out-Null; Remove-Proxy ([bool]$Purge); return }
  if ($Logs) { Show-Log; return }
  if ($Status) { Show-Details; return }
  $installed = Test-Path (Join-Path $InstallDir 'src\proxy.mjs')
  if ($installed) { Get-NodeMajor | Out-Null }
  if ($Update) { Install-All $false ([bool]$Login); return }
  $anyOption = $Public -or $ListenHost -or $Port -gt 0 -or $ApiKey -or $Login -or $Yes -or $SkipCheck -or $NoAutostart
  if ($installed -and $Interactive -and -not $anyOption) { Show-Menu; return }
  Install-All $true ([bool]$Login)
}

try {
  Main
} catch {
  Write-Host ''
  Write-Host "error: $($_.Exception.Message)" -ForegroundColor Red
} finally {
  if ($script:TempDir -and (Test-Path $script:TempDir)) { Remove-Item $script:TempDir -Recurse -Force -ErrorAction SilentlyContinue }
}
# Opened from the Start menu shortcut: keep the window until a key is pressed.
if ($PSCommandPath -and $Interactive -and $Host.Name -eq 'ConsoleHost') { Read-Host 'Press Enter to close' | Out-Null }
