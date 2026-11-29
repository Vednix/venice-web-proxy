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

  OpenCode on this computer, proxy on another one (nothing is installed here
  but the OpenCode settings):
    & ([scriptblock]::Create((irm https://raw.githubusercontent.com/Vednix/venice-web-proxy/main/install.ps1))) -ConnectTo http://SERVER:3456/v1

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
  [string]$ConnectTo = '',
  [switch]$Uninstall,
  [switch]$Purge
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'   # Invoke-WebRequest is very slow with the progress bar
try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch {}

$RepoSlug = 'Vednix/venice-web-proxy'
$script:RepoBranch = if ($env:VENICE_WEB_BRANCH) { $env:VENICE_WEB_BRANCH } else { 'main' }   # a branch to test before it is merged
# an install keeps following the branch it came from (see Read-InstalledVersion)
$InstallDir = if ($env:VENICE_WEB_INSTALL_DIR) { $env:VENICE_WEB_INSTALL_DIR } else { Join-Path $env:LOCALAPPDATA 'venice-web-proxy' }
# the same folder the proxy itself uses (src/lib/env.mjs defaultConfigDir):
# .config\venice-web-proxy; installs from before the rename used
# .config\opencode\venice-web, which stays in use until Move-OldConfig moves it
$ConfigBase = if ($env:XDG_CONFIG_HOME) { $env:XDG_CONFIG_HOME } else { Join-Path $env:USERPROFILE '.config' }
$NewConfigDir = Join-Path $ConfigBase 'venice-web-proxy'
$OldConfigDir = Join-Path $ConfigBase 'opencode\venice-web'
$ConfigDir = if ($env:VENICE_WEB_CONFIG_DIR) { $env:VENICE_WEB_CONFIG_DIR } elseif (-not (Test-Path $NewConfigDir) -and (Test-Path $OldConfigDir)) { $OldConfigDir } else { $NewConfigDir }
$EnvFile = Join-Path $ConfigDir 'env'
$SessionFile = Join-Path $ConfigDir 'session.json'
$LogFile = Join-Path $ConfigDir 'proxy.log'
$OpenCodeConfig = if ($env:OPENCODE_CONFIG) { $env:OPENCODE_CONFIG } else { Join-Path $env:USERPROFILE '.config\opencode\opencode.json' }
$Launcher = Join-Path $InstallDir 'start-proxy.ps1'
$Shortcut = Join-Path ([Environment]::GetFolderPath('Programs')) 'Venice Web Proxy.lnk'
$StartupLink = Join-Path ([Environment]::GetFolderPath('Startup')) 'Venice Web Proxy.lnk'
$FirewallPrefix = 'Venice Web Proxy (TCP'
$DefaultModel = 'deepseek-v4-1-flash-uncensored'
$Interactive = -not $Yes
$script:MenuDone = $false
$script:Quit = $false
$script:CloseText = 'Press Enter to close'
$script:UpdateState = $null
$script:WentBack = $false
$script:SkipPause = $false

# ------------------------------------------------------------------ look and feel

function Say([string]$Text = '') { Write-Host "  $Text" }
function Dim([string]$Text) { Write-Host "  $Text" -ForegroundColor DarkGray }
function Ok([string]$Text) { Write-Host '  [ok] ' -ForegroundColor Green -NoNewline; Write-Host $Text }
function Warn([string]$Text) { Write-Host '  [!]  ' -ForegroundColor Yellow -NoNewline; Write-Host $Text -ForegroundColor Yellow }
function Fail([string]$Text) { throw $Text }

function Banner {
  Write-Host ''
  Write-Host '  ==================================================================' -ForegroundColor DarkCyan
  Write-Host '     Venice Web Proxy' -ForegroundColor Cyan
  Write-Host '     your venice.ai models in Open WebUI, Jan, OpenCode, Codex' -ForegroundColor DarkCyan
  Write-Host '  ==================================================================' -ForegroundColor DarkCyan
}

function Step([string]$Number, [string]$Title) {
  Write-Host ''
  Write-Host "  [$Number] " -ForegroundColor Cyan -NoNewline
  Write-Host $Title -ForegroundColor White
}

# One look everywhere: Banner, Step, Section headings, Row label/value lines,
# Option lines, and Ok / Warn / Dim messages.
function Section([string]$Title, [string]$Color = 'DarkCyan') { Write-Host ''; Write-Host "   $Title" -ForegroundColor $Color }
function Row([string]$Label, [string]$Value, [string]$Color = 'White', [string]$Note = '') {
  Write-Host ('   {0,-12}' -f $Label) -ForegroundColor DarkGray -NoNewline
  if ($Note) { Write-Host $Value -ForegroundColor $Color -NoNewline; Write-Host "   $Note" -ForegroundColor DarkGray }
  else { Write-Host $Value -ForegroundColor $Color }
}
# the update sign: [!] with the ! in red, the brackets in yellow
function Write-UpdateMark {
  Write-Host '[' -ForegroundColor Yellow -NoNewline
  Write-Host '!' -ForegroundColor Red -NoNewline
  Write-Host ']' -ForegroundColor Yellow -NoNewline
}
function Option([string]$Key, [string]$Text, [string]$Hint = '') {
  Write-Host "    $Key) " -ForegroundColor Cyan -NoNewline
  Write-Host $Text -NoNewline
  if ($Hint) { Write-Host "  $Hint" -ForegroundColor DarkGray } else { Write-Host '' }
}

function Ask([string]$Prompt, [string]$Default = '') {
  Write-Host "  > $Prompt" -ForegroundColor White -NoNewline
  if ($Default) { Write-Host " [$Default]" -ForegroundColor DarkGray -NoNewline }
  Write-Host ': ' -NoNewline
  $answer = Read-Host
  if ([string]::IsNullOrWhiteSpace($answer)) { return $Default }
  return $answer.Trim()
}

function AskYesNo([string]$Prompt, [bool]$Default) {
  # the default in capitals; yes in green, no in red
  $yes = if ($Default) { 'Y' } else { 'y' }
  $no = if ($Default) { 'n' } else { 'N' }
  Write-Host "  > $Prompt" -ForegroundColor White -NoNewline
  Write-Host ' [' -ForegroundColor DarkGray -NoNewline
  Write-Host $yes -ForegroundColor Green -NoNewline
  Write-Host '/' -ForegroundColor DarkGray -NoNewline
  Write-Host $no -ForegroundColor Red -NoNewline
  Write-Host ']: ' -ForegroundColor DarkGray -NoNewline
  $answer = Read-Host
  if ([string]::IsNullOrWhiteSpace($answer)) { return $Default }
  return $answer.Trim().ToLower().StartsWith('y')
}

function AskSecret([string]$Prompt) {
  Write-Host "  > $Prompt" -ForegroundColor White -NoNewline
  Write-Host ': ' -NoNewline
  $secure = Read-Host -AsSecureString
  $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
  try { return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr).Trim() }
  finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
}

# Runs node and shows its lines as they come: doctor's [ok] / [x] / [i]
# markers in colour, everything else dimmed, without timestamps. Returns only
# the exit code (node's stderr never becomes a PowerShell error).
function Write-NodeLine($Line) {
  $text = if ($Line -is [Management.Automation.ErrorRecord]) { $Line.Exception.Message } else { [string]$Line }
  $text = ($text -replace '^\d{4}-\d\d-\d\dT[\d:.]+Z\s+', '').Trim()
  if (-not $text) { return }
  if ($text -match '^\[ok\]\s*(.*)$') { Write-Host '  [ok] ' -ForegroundColor Green -NoNewline; Write-Host $Matches[1] }
  elseif ($text -match '^\[x\]\s*(.*)$') { Write-Host '  [x]  ' -ForegroundColor Red -NoNewline; Write-Host $Matches[1] -ForegroundColor Red }
  elseif ($text -match '^\[i\]\s*(.*)$') { Dim "[i]  $($Matches[1])" }
  elseif ($text -match '^\[!\]\s*(.*)$') { Write-Host "  [!]  $($Matches[1])" -ForegroundColor Yellow }
  # the format of older versions (an installed copy not updated yet)
  elseif ($text -match '^ok\s+(.*)$') { Write-Host '  [ok] ' -ForegroundColor Green -NoNewline; Write-Host $Matches[1] }
  elseif ($text -match '^FAIL\s+(.*)$') { Write-Host '  [x]  ' -ForegroundColor Red -NoNewline; Write-Host $Matches[1] -ForegroundColor Red }
  elseif ($text -eq 'all checks passed') { Write-Host '  All checks passed.' -ForegroundColor Green }
  elseif ($text -match 'What to do:$' -or $text -match '^- ') { Write-Host "  $text" -ForegroundColor Yellow }
  elseif ($text -eq 'All checks passed.') { Write-Host "  $text" -ForegroundColor Green }
  else { Dim "  $text" }
}

function Invoke-Node {
  param([string[]]$Arguments, [string]$InputText = $null, [switch]$Quiet)
  $previous = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    # a pipeline, not a variable: each line shows up as soon as node prints it
    if ($null -ne $InputText) { $InputText | & $script:NodeExe @Arguments 2>&1 | ForEach-Object { if (-not $Quiet) { Write-NodeLine $_ } } }
    else { & $script:NodeExe @Arguments 2>&1 | ForEach-Object { if (-not $Quiet) { Write-NodeLine $_ } } }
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
function Set-Settings([bool]$AskQuestions, [switch]$CanGoBack) {
  $currentHost = Get-Setting 'VENICE_WEB_HOST'
  $currentPort = Get-Setting 'VENICE_WEB_PORT'
  $currentKey = Get-Setting 'VENICE_WEB_API_KEY'
  $script:HostValue = if ($ListenHost) { $ListenHost } elseif ($Public) { '0.0.0.0' } elseif ($currentHost) { $currentHost } else { '127.0.0.1' }
  $script:PortValue = if ($Port -gt 0) { "$Port" } elseif ($currentPort) { $currentPort } else { '3456' }

  if ($AskQuestions -and $Interactive -and -not $ListenHost -and -not $Public) {
    $default = if (Test-Loopback $script:HostValue) { '1' } else { '2' }
    Option '1' 'Only this computer' '(simplest)'
    Option '2' 'Other devices too' '(another PC, a phone, a server running Open WebUI; protected by an API key)'
    if ($CanGoBack) { Option '0' 'Back' '(change nothing)' }
    $choice = Ask 'Choose' $default
    if ($CanGoBack -and $choice -eq '0') { $script:WentBack = $true; return }
    if ($choice -eq '2') { if (Test-Loopback $script:HostValue) { $script:HostValue = '0.0.0.0' } } else { $script:HostValue = '127.0.0.1' }
    $script:PortValue = Ask 'Port (Enter keeps it)' $script:PortValue
  } elseif ($AskQuestions -and $Interactive -and $Port -le 0) {
    $script:PortValue = Ask 'Port (Enter keeps it)' $script:PortValue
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
  if (Test-Loopback $script:HostValue) { Ok "for this computer only, port $($script:PortValue)" }
  else { Ok "for other devices too, port $($script:PortValue), with an API key" }
}

# ------------------------------------------------------------------ proxy process and autostart

# The launcher loop and the node process it restarts.
function Get-ProxyProcesses {
  $proxyPath = Join-Path $InstallDir 'src\proxy.mjs'
  $processes = Get-CimInstance Win32_Process -Filter "Name='node.exe' OR Name='powershell.exe'" -ErrorAction SilentlyContinue
  return @($processes | Where-Object { $_.CommandLine -and (([string]$_.CommandLine).Contains($proxyPath) -or ([string]$_.CommandLine).Contains($Launcher)) })
}

function Stop-Proxy {
  # the launcher first, or it starts node again
  $processes = Get-ProxyProcesses | Sort-Object { if ($_.Name -eq 'powershell.exe') { 0 } else { 1 } }
  foreach ($process in $processes) {
    try { Stop-Process -Id $process.ProcessId -Force -ErrorAction SilentlyContinue } catch {}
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

function Test-Autostart { return (Test-Path $StartupLink) }

function Disable-Autostart { if (Test-Path $StartupLink) { Remove-Item $StartupLink -Force } }

# Asked at install time: most people never read about the Startup folder, so
# say what it is and where to turn it off.
function Set-Autostart([bool]$AskQuestions, [bool]$WasInstalled) {
  if ($NoAutostart) { $enable = $false }
  elseif ($AskQuestions -and $Interactive) {
    Say 'The proxy can start by itself, hidden, every time you sign in to Windows.'
    Dim 'It is a shortcut in your Startup folder (no administrator); you can turn it off'
    Dim 'later in the Start menu ("Venice Web Proxy") or in Task Manager > Startup apps.'
    $enable = AskYesNo 'Start it by itself when you sign in to Windows?' $true
  }
  elseif ($WasInstalled) { $enable = Test-Autostart }
  else { $enable = $true }
  if ($enable) { Register-Autostart; Ok 'starts by itself when you sign in to Windows' }
  else { Disable-Autostart; Ok 'does not start with Windows: open "Venice Web Proxy" in the Start menu and pick "Start, restart or stop the proxy" to start it' }
}

function Start-Proxy {
  Start-Process -FilePath 'powershell.exe' -WindowStyle Hidden -ArgumentList @('-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-File', "`"$Launcher`"")
}

function Wait-Proxy {
  $portValue = Get-Setting 'VENICE_WEB_PORT'; if (-not $portValue) { $portValue = '3456' }
  $hostValue = Get-Setting 'VENICE_WEB_HOST'
  $address = if (-not $hostValue -or $hostValue -eq '0.0.0.0' -or $hostValue -eq '::') { '127.0.0.1' } else { $hostValue }
  for ($i = 0; $i -lt 15; $i++) {
    try {
      $response = Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 -Uri "http://${address}:$portValue/health"
      if ($response.StatusCode -eq 200) { return $true }
    } catch {}
    Start-Sleep -Seconds 1
  }
  return $false
}

function Restart-Proxy {
  $was = if (Get-ProxyProcesses) { 'restarted' } else { 'started' }
  Stop-Proxy
  Start-Proxy
  if (Wait-Proxy) { Ok "${was}: the proxy is running" } else { Warn "the proxy does not answer yet; see the log: $LogFile" }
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
  $rule = "$FirewallPrefix $($script:PortValue))"
  if (Get-NetFirewallRule -DisplayName $rule -ErrorAction SilentlyContinue) { return }
  if ($Interactive -and -not (AskYesNo "Let other devices through the Windows firewall on port $($script:PortValue)? (one administrator prompt)" $true)) {
    Dim 'Windows may ask about it the first time the proxy runs: answer Allow.'
    return
  }
  $command = "New-NetFirewallRule -DisplayName '$rule' -Direction Inbound -Protocol TCP -LocalPort $($script:PortValue) -Action Allow -Profile Any | Out-Null"
  try {
    Start-Process powershell.exe -Verb RunAs -Wait -WindowStyle Hidden -ArgumentList @('-NoProfile', '-Command', $command)
    Ok "firewall: port $($script:PortValue) open (the API key protects it)"
  } catch {
    Warn 'the firewall rule was not added; Windows asks the first time the proxy runs'
  }
}

function Remove-FirewallRules {
  $rules = @(Get-NetFirewallRule -DisplayName "$FirewallPrefix*" -ErrorAction SilentlyContinue)
  if (-not $rules.Count) { return }
  if ($Interactive -and -not (AskYesNo 'Remove the firewall rule too? (one administrator prompt)' $true)) { return }
  try {
    Start-Process powershell.exe -Verb RunAs -Wait -WindowStyle Hidden -ArgumentList @('-NoProfile', '-Command', "Remove-NetFirewallRule -DisplayName '$FirewallPrefix*'")
    Ok 'firewall rule removed'
  } catch {
    Warn 'the firewall rule stays: remove "Venice Web Proxy" in Windows Defender Firewall'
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

function Get-Browsers {
  $previous = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    $json = (& $script:NodeExe (Join-Path $InstallDir 'src\login.mjs') --list-browsers 2>$null) -join ''
    # piping enumerates the array (5.1's ConvertFrom-Json returns it as one object)
    return @(($json | ConvertFrom-Json) | ForEach-Object { $_ })
  } catch { return @() } finally { $ErrorActionPreference = $previous }
}

function SignIn-Window($Browser) {
  Say ''
  Say "A $($Browser.label) window opens on venice.ai. Sign in there as usual"
  Say '(Google, e-mail code, ...).'
  Write-Host "  Once you are signed in to your account there, close that $($Browser.label) window:" -ForegroundColor Cyan
  Write-Host '  the installer continues as soon as the window is closed.' -ForegroundColor Cyan
  Dim 'It is a separate window with its own profile: your normal browser is not touched.'
  $code = Invoke-Node -Arguments @((Join-Path $InstallDir 'src\login.mjs'), '--window', $Browser.id)
  return ($code -eq 0)
}

function SignIn-Paste {
  Say ''
  Say 'Copy the login cookie from a browser where you are signed in to venice.ai:'
  Say '  1. open https://venice.ai in Chrome or Edge and press F12'
  Say '  2. open the Network tab, press F5, and type tokens in the filter box'
  Say '  3. click the POST request to clerk.venice.ai named tokens?... (it repeats'
  Say '     every minute or so: wait for it if the list stays empty)'
  Say '  4. under Headers > Request Headers, right-click the value of "cookie" > Copy value'
  Say '  5. copy the value of "user-agent" from the same list too'
  Dim 'Or: Application tab > Storage > Cookies > clerk.venice.ai > the Value of __client.'
  Dim 'The whole cookie line, or only the __client value, both work.'
  Warn 'The cookie is your login: paste it only here and never share it.'
  for ($attempt = 1; $attempt -le 3; $attempt++) {
    $cookie = AskSecret 'Paste the cookie (it stays hidden)'
    if (-not $cookie) { Dim 'nothing pasted'; continue }
    # hidden input shows only stars: say how much arrived, a cookie is long
    if ($cookie.Length -lt 40) {
      Warn "only $($cookie.Length) characters arrived; a login cookie is much longer."
      Dim 'Paste with Ctrl+V or a right-click, then press Enter.'
      continue
    }
    Dim "received $($cookie.Length) characters"
    $agent = Ask 'Paste the user-agent (Enter: a recent Chrome on Windows)' ''
    $arguments = @((Join-Path $InstallDir 'src\login.mjs'), '--cookie', '-')
    if ($agent) { $arguments += @('--ua', $agent) }
    $code = Invoke-Node -Arguments $arguments -InputText $cookie
    if ($code -eq 0) { return $true }
    Warn 'That did not work. Copy the cookie again from a fresh request and retry.'
  }
  return $false
}

function Invoke-SignIn([switch]$CanGoBack) {
  $browsers = @(Get-Browsers)
  $ok = $false
  if ($browsers.Count) {
    Option '1' 'Sign in with a browser window' '(recommended)'
    Option '2' 'Paste the login cookie' '(advanced, or a browser on another computer)'
    if ($CanGoBack) { Option '0' 'Back' '(keep the current sign-in)' }
    $choice = Ask 'Choose' '1'
    if ($CanGoBack -and $choice -eq '0') { $script:WentBack = $true; return $false }
    if ($choice -ne '2') {
      $browser = $browsers[0]
      if ($browsers.Count -gt 1) {
        Say 'Which browser?'
        for ($i = 0; $i -lt $browsers.Count; $i++) { Option "$($i + 1)" $browsers[$i].label }
        $pick = 0
        if ([int]::TryParse((Ask 'Choose' '1'), [ref]$pick) -and $pick -ge 1 -and $pick -le $browsers.Count) { $browser = $browsers[$pick - 1] }
      }
      $ok = SignIn-Window $browser
      if (-not $ok -and (AskYesNo 'That did not work. Paste the cookie instead?' $true)) { $ok = SignIn-Paste }
    } else { $ok = SignIn-Paste }
  } else {
    Dim 'No Edge, Chrome or Brave found here, so the cookie is copied by hand.'
    if ($CanGoBack -and -not (AskYesNo 'Paste the login cookie now?' $true)) { $script:WentBack = $true; return $false }
    $ok = SignIn-Paste
  }
  if ($ok) { Ok "signed in as $(Get-Account)" } else { Warn 'not signed in yet: open "Venice Web Proxy" in the Start menu and pick "Sign in again"' }
  return $ok
}

# ------------------------------------------------------------------ report

function Show-Details {
  $hostValue = Get-Setting 'VENICE_WEB_HOST'; if (-not $hostValue) { $hostValue = '127.0.0.1' }
  $portValue = Get-Setting 'VENICE_WEB_PORT'; if (-not $portValue) { $portValue = '3456' }
  $keyValue = Get-Setting 'VENICE_WEB_API_KEY'
  $account = Get-Account
  Section 'Put these into your app (Open WebUI, Jan, OpenCode, ...)' 'Green'
  if (Test-Loopback $hostValue) {
    Row 'Base URL' "http://127.0.0.1:$portValue/v1" 'White' '(this PC only)'
  } else {
    $addresses = @(Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue | Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' })
    Row 'Base URL' "http://127.0.0.1:$portValue/v1" 'White' '(on this PC)'
    foreach ($address in $addresses) { Row '' "http://$($address.IPAddress):$portValue/v1" 'White' "(other devices, $($address.InterfaceAlias))" }
  }
  if ($keyValue) { Row 'API key' $keyValue } else { Row 'API key' 'none needed' 'White' '(type anything if the app insists)' }
  Row 'Models' 'pick any in your app' 'White' "(a good start: $DefaultModel)"
  if ($account) { Row 'Account' $account } else { Row 'Account' 'not signed in yet' 'Yellow' }
  Write-Host ''
  if (-not (Test-Loopback $hostValue)) { Dim 'Plain HTTP: on a network you do not trust, the key and the chats can be read on the way.' }
  if (Test-Autostart) { Dim 'It runs in the background and starts by itself when you sign in to Windows.' }
  else { Dim 'It runs in the background until you sign out; it does not start with Windows.' }
  Dim 'Manage it from the Start menu: "Venice Web Proxy".'
  if ($keyValue -and $Interactive) {
    if (AskYesNo 'Copy the API key to the clipboard?' $true) { Set-Clipboard -Value $keyValue; Ok 'API key copied: paste it into your app with Ctrl+V' }
  }
}

function Show-Log {
  Section 'Proxy log (last 40 lines)'
  Dim $LogFile
  $settings = @(Get-Content $EnvFile -ErrorAction SilentlyContinue)
  $level = ($settings | Where-Object { $_ -match '^VENICE_WEB_LOG_LEVEL=' } | Select-Object -Last 1) -replace '^VENICE_WEB_LOG_LEVEL=["'']?([^"'']*)["'']?\s*$', '$1'
  if (-not $level -and ($settings | Where-Object { $_ -match '^VENICE_WEB_LOG=["'']?(0|off|false|no)["'']?\s*$' })) { $level = 'off' }
  if ($level -eq 'off') { Dim 'log level Off: the proxy writes nothing' }
  elseif ($level -eq 'errors') { Dim 'log level Errors only: the proxy writes problems and warnings only' }
  Write-Host ''
  if ((Test-Path $LogFile) -and (Get-Item $LogFile).Length -gt 0) {
    # the time dimmed, problems in colour
    Get-Content $LogFile -Tail 40 -Encoding UTF8 | ForEach-Object {
      $line = [string]$_
      $color = if ($line -match '(?i)\b(error|failed|refused|blocked)\b') { 'Red' } elseif ($line -match '(?i)\b(warn|warning|retry|retrying)\b|~ ') { 'Yellow' } else { 'Gray' }
      if ($line -match '^(\d{4}-\d\d-\d\dT[\d:.]+Z)\s+(.*)$') {
        Write-Host "   $($Matches[1].Substring(11, 8)) " -ForegroundColor DarkGray -NoNewline; Write-Host $Matches[2] -ForegroundColor $color
      } else { Write-Host "   $line" -ForegroundColor $color }
    }
  }
  else { Dim 'no log yet' }
}

# Stop-Process returns before Windows lets go of the files; retry a few times.
function Remove-Folder([string]$Folder) {
  for ($i = 0; $i -lt 10; $i++) {
    if (-not (Test-Path $Folder)) { return $true }
    try { Remove-Item $Folder -Recurse -Force -ErrorAction Stop; return $true } catch { Start-Sleep -Milliseconds 700 }
  }
  # Still busy (a window opened in that folder, a slow antivirus): delete it a
  # little later, but only while it still carries the marker. An install
  # started in the meantime removes the marker, so its new files stay.
  $marker = Join-Path $Folder '.removing'
  try { [IO.File]::WriteAllText($marker, 'deleted by the uninstaller') } catch {}
  $quoted = $Folder.Replace('"', '')
  Start-Process -FilePath 'cmd.exe' -WindowStyle Hidden -ArgumentList @('/c', "timeout /t 5 /nobreak >nul & if exist `"$quoted\.removing`" rmdir /s /q `"$quoted`"")
  Warn "$Folder is still in use; it is deleted in a few seconds (if it stays, delete it after a restart)"
  return $false
}

# One question per choice, then the whole list and a last "continue?".
function Confirm-Uninstall {
  if (-not (AskYesNo 'Uninstall Venice Web Proxy?' $false)) { return $null }
  $removeData = AskYesNo 'Also delete the sign-in, settings and log?' $false
  Write-Host ''
  Say 'This removes:'
  Dim '  - the program, the Start menu entry and the start with Windows'
  if (Test-Path $OpenCodeConfig) { Dim '  - the "venice-web" models in OpenCode' }
  if (@(Get-NetFirewallRule -DisplayName "$FirewallPrefix*" -ErrorAction SilentlyContinue).Count) { Dim '  - the firewall rule (asks once more)' }
  if ($removeData) { Dim "  - your sign-in, settings and log ($ConfigDir)" }
  else { Say 'It keeps:'; Dim "  - your sign-in and settings ($ConfigDir), reused if you install again" }
  if (-not (AskYesNo 'Continue?' $false)) { Dim 'nothing was removed'; return $null }
  return $removeData
}

function Remove-Proxy([bool]$RemoveData) {
  # the Start menu shortcut starts in the install folder: a folder in use cannot be deleted
  $here = (Get-Location).Path
  Set-Location -Path $env:USERPROFILE
  Stop-Proxy
  Start-Sleep -Seconds 1
  foreach ($link in @($Shortcut, $StartupLink)) { if (Test-Path $link) { Remove-Item $link -Force } }
  if ((Test-Path $OpenCodeConfig) -and (Test-Path (Join-Path $InstallDir 'src\sync.mjs')) -and $script:NodeExe) {
    Invoke-Node -Quiet -Arguments @((Join-Path $InstallDir 'src\sync.mjs'), '--remove', '--config', $OpenCodeConfig) | Out-Null
    Ok 'removed the "venice-web" models from OpenCode'
  }
  Ok 'removed the Start menu entry and the start with Windows'
  if (Remove-Folder $InstallDir) { Ok "removed the program ($InstallDir)" }
  if ($RemoveData) {
    if (Remove-Folder $ConfigDir) { Ok "deleted the sign-in, settings and log ($ConfigDir)" }
  }
  Remove-FirewallRules
  Section 'Venice Web Proxy is uninstalled.' 'Green'
  if (-not $RemoveData) { Dim "Your sign-in and settings stay in ${ConfigDir}: installing again reuses them." }
  Dim 'Node.js stays installed (other programs may use it); remove it in Settings > Apps if you like.'
  if ($here -and (Test-Path $here)) { Set-Location -Path $here }
}

# ------------------------------------------------------------------ steps

function Install-Node {
  $major = Get-NodeMajor
  if ($major -ge 22) { Ok "Node.js $major"; return }
  if ($major -gt 0) { Say "Node.js $major is installed; the proxy needs 22 or newer." } else { Say 'The proxy needs Node.js (22 or newer), which is not installed yet.' }
  $winget = Get-Command winget.exe -ErrorAction SilentlyContinue
  if (-not $winget) { Fail 'install Node.js LTS from https://nodejs.org, then run this installer again' }
  if ($Interactive -and -not (AskYesNo 'Install the current Node.js LTS now?' $true)) { Fail 'Node.js 22 or newer is required' }
  Dim 'installing Node.js LTS with winget (a minute or two; Windows may ask for approval)...'
  & $winget.Source install --exact --id OpenJS.NodeJS.LTS --source winget --accept-source-agreements --accept-package-agreements | Out-Host
  Refresh-Path
  $major = Get-NodeMajor
  if ($major -lt 22) { Fail 'Node.js 22 or newer is still not available; install the LTS from https://nodejs.org and run this again (a new PowerShell window may be needed)' }
  Ok "Node.js $major installed"
}

# ------------------------------------------------------------------ updates

# The commit and branch this install came from (.version), or $null.
function Read-InstalledVersion {
  $versionFile = Join-Path $InstallDir '.version'
  if (-not (Test-Path $versionFile)) { return $null }
  $parts = @(([IO.File]::ReadAllText($versionFile)).Trim() -split '\s+')
  if ($parts[0] -notmatch '^[0-9a-f]{40}$') { return $null }
  $branch = if ($parts.Count -ge 2) { $parts[1] } else { 'main' }
  return @{ Commit = $parts[0]; Branch = $branch }
}

# The newest commit of the branch on GitHub, or $null (offline, rate limited).
# A test branch that is gone (merged and deleted) falls back to main.
function Get-LatestCommit {
  foreach ($branchName in (@($script:RepoBranch, 'main') | Select-Object -Unique)) {
    try {
      $branch = Invoke-RestMethod -UseBasicParsing -TimeoutSec 4 -Uri "https://api.github.com/repos/$RepoSlug/branches/$branchName" -Headers @{ 'User-Agent' = 'venice-web-proxy-installer' }
      $sha = [string]$branch.commit.sha
      if ($sha -match '^[0-9a-f]{40}$') { $script:RepoBranch = $branchName; return $sha }
    } catch {
      $status = $null
      try { $status = [int]$_.Exception.Response.StatusCode } catch {}
      if ($status -ne 404) { return $null }
    }
  }
  return $null
}

# 'available', 'current', 'norecord' (installed before versions were recorded)
# or 'unknown' (no answer from GitHub).
function Get-UpdateState {
  $installed = Read-InstalledVersion
  if (-not $installed) { return 'norecord' }
  $latest = Get-LatestCommit
  if (-not $latest) { return 'unknown' }
  if ($latest -eq $installed.Commit) { return 'current' }
  return 'available'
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
  Dim 'downloading the latest version...'
  # set by hand for a test: say so, or a forgotten variable installs an old copy silently
  if ($env:VENICE_WEB_REPO_ZIP) { Warn "downloading VENICE_WEB_REPO_ZIP=$($env:VENICE_WEB_REPO_ZIP) (remove it with: Remove-Item Env:VENICE_WEB_REPO_ZIP)" }
  $url = if ($env:VENICE_WEB_REPO_ZIP) { $env:VENICE_WEB_REPO_ZIP } else { "https://github.com/$RepoSlug/archive/refs/heads/$($script:RepoBranch).zip" }
  $script:SourceCommit = $null
  if (-not $env:VENICE_WEB_REPO_ZIP) {
    # download that exact commit, so the menu can tell later whether there is a newer one
    $latest = Get-LatestCommit
    if ($latest) { $script:SourceCommit = $latest; $url = "https://github.com/$RepoSlug/archive/$latest.zip" }
  }
  Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $zip
  Expand-Archive -Path $zip -DestinationPath $temp -Force
  $folder = Get-ChildItem -Path $temp -Directory | Select-Object -First 1
  if (-not $folder -or -not (Test-Path (Join-Path $folder.FullName 'src\proxy.mjs'))) { Fail 'the download does not contain the proxy' }
  return $folder.FullName
}

function Test-Cloudflare([string]$Source) {
  if ($SkipCheck) { Dim 'skipped (-SkipCheck)'; return }
  $code = Invoke-Node -Arguments @((Join-Path $Source 'src\preflight.mjs'))
  if ($code -eq 0) { Ok 'Venice answers from this internet connection'; return }
  if ($code -eq 1) {
    Warn 'Cloudflare blocks this internet connection: the proxy cannot work from here.'
    if ($Interactive -and (AskYesNo 'Install anyway?' $false)) { return }
    Fail 'nothing was installed (-SkipCheck installs anyway)'
  }
  Warn 'the check was inconclusive; continuing'
}

function Copy-Code([string]$Source) {
  New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
  # an uninstall that could not finish leaves this marker for a delayed delete: keep the new install
  $marker = Join-Path $InstallDir '.removing'
  if (Test-Path $marker) { Remove-Item $marker -Force }
  foreach ($item in @('src', 'scripts', 'packaging', 'docs', 'package.json', 'README.md', 'LICENSE', 'install.ps1', 'install.sh')) {
    $from = Join-Path $Source $item
    if (-not (Test-Path $from)) { continue }
    $to = Join-Path $InstallDir $item
    if (Test-Path $to) { Remove-Item $to -Recurse -Force }
    Copy-Item $from $to -Recurse -Force
  }
  $versionFile = Join-Path $InstallDir '.version'
  if ($script:SourceCommit) { [IO.File]::WriteAllText($versionFile, "$($script:SourceCommit) $($script:RepoBranch)`n") }
  elseif (Test-Path $versionFile) { Remove-Item $versionFile -Force }
  Ok "installed in $InstallDir"
}

function Invoke-Sync {
  $opencode = Get-Command opencode -ErrorAction SilentlyContinue
  if (-not $opencode -and -not (Test-Path $OpenCodeConfig)) { return }
  $code = Invoke-Node -Arguments @((Join-Path $InstallDir 'src\sync.mjs'), '--config', $OpenCodeConfig)
  if ($code -eq 0) { Ok 'OpenCode: models added (restart OpenCode to see them)' }
}

# The settings folder from before the rename moves to .config\venice-web-proxy
# (the proxy must be stopped: Windows cannot move a folder with an open file).
function Move-OldConfig {
  if ($env:VENICE_WEB_CONFIG_DIR) { return }
  # both folders exist: an old program may have written a newer sign-in into the old one
  $oldSession = Join-Path $OldConfigDir 'session.json'
  if ($ConfigDir -ne $OldConfigDir -and (Test-Path $oldSession)) {
    $newer = -not (Test-Path $SessionFile) -or ((Get-Item $oldSession).LastWriteTime -gt (Get-Item $SessionFile).LastWriteTime)
    if ($newer) {
      try {
        Copy-Item -LiteralPath $oldSession -Destination $SessionFile -Force -ErrorAction Stop
        Ok "took the newer sign-in from $OldConfigDir"
      } catch { }
    }
  }
  if ($ConfigDir -ne $OldConfigDir -or (Test-Path $NewConfigDir)) { return }
  try {
    Move-Item -LiteralPath $OldConfigDir -Destination $NewConfigDir -ErrorAction Stop
    $script:ConfigDir = $NewConfigDir
    $script:EnvFile = Join-Path $NewConfigDir 'env'
    $script:SessionFile = Join-Path $NewConfigDir 'session.json'
    $script:LogFile = Join-Path $NewConfigDir 'proxy.log'
    Ok "moved the sign-in and settings to $NewConfigDir"
  } catch {
    Dim "kept the settings in $OldConfigDir (could not move it: $($_.Exception.Message))"
  }
}

function Install-All([bool]$AskQuestions, [bool]$ForceLogin) {
  Banner
  Step '1/6' 'Node.js'
  Install-Node
  if (-not (Get-Command curl.exe -ErrorAction SilentlyContinue)) { Fail 'curl.exe is missing (it ships with Windows 10 1803 and later)' }
  Step '2/6' 'Download'
  $source = Get-Source
  Step '3/6' 'Can this connection reach Venice?'
  if ($AskQuestions) { Test-Cloudflare $source } else { Dim 'checked at install time' }
  Stop-Proxy
  Move-OldConfig
  $wasInstalled = Test-Path (Join-Path $InstallDir 'src\proxy.mjs')
  Copy-Code $source
  New-Item -ItemType Directory -Force -Path $ConfigDir | Out-Null
  Step '4/6' 'Who will use the proxy?'
  Set-Settings $AskQuestions
  Step '5/6' 'Sign in to venice.ai'
  $account = Get-Account
  if ($ForceLogin -or -not $account) {
    if ($Interactive) { Invoke-SignIn | Out-Null } else { Warn 'not signed in: run the installer again without -Yes' }
  } else { Ok "signed in as $account" }
  Step '6/6' 'Start'
  Invoke-Sync
  Write-Launcher
  Set-Autostart $AskQuestions $wasInstalled
  if (-not (Test-Loopback $script:HostValue)) { Add-FirewallRule }
  New-StartMenuShortcut
  Ok 'Start menu: "Venice Web Proxy" (update, sign in again, settings, log, uninstall)'
  Restart-Proxy
  Show-Details
  Complete-Install
}

# The last thing people read: either "done" or the one step still missing.
function Complete-Install {
  if (-not (Get-Account) -and $Interactive) {
    Section 'NEXT STEP: sign in to venice.ai' 'Yellow'
    Say 'The proxy runs, but cannot answer your apps until it is signed in.'
    if (AskYesNo 'Sign in now?' $true) {
      if (Invoke-SignIn) { Restart-Proxy }
    }
  }
  # the last thing on screen, framed like the banner so it is read
  $signedIn = [bool](Get-Account)
  $color = if ($signedIn) { 'Green' } else { 'Yellow' }
  $frame = if ($signedIn) { 'DarkGreen' } else { 'DarkYellow' }
  Write-Host ''
  Write-Host '  ==================================================================' -ForegroundColor $frame
  if ($signedIn) { Write-Host '     [ok] All done. Venice Web Proxy is installed.' -ForegroundColor $color }
  else { Write-Host '     [!]  Installed, but not signed in to venice.ai yet.' -ForegroundColor $color }
  Write-Host ''
  Write-Host '     To sign in again, change settings, update or uninstall:' -ForegroundColor White
  Write-Host '     Start menu > ' -ForegroundColor White -NoNewline; Write-Host '"Venice Web Proxy"' -ForegroundColor Cyan
  Write-Host '  ==================================================================' -ForegroundColor $frame
}

# OpenCode here, proxy elsewhere: only the OpenCode settings are written,
# from a temporary download. Run it again after an update of the proxy.
function Connect-OpenCode([string]$Url) {
  $base = $Url.TrimEnd('/')
  if ($base -notmatch '^https?://') { $base = "http://$base" }
  if ($base -notmatch '/v1$') { $base = "$base/v1" }
  Banner
  Say "Connects OpenCode on this computer to the proxy at $base."
  Step '1/3' 'Node.js'
  Install-Node
  Step '2/3' 'The proxy'
  $key = $ApiKey
  if (-not $key -and $Interactive) { $key = Ask 'API key of that proxy (Enter if it has none)' '' }
  $headers = @{}
  if ($key) { $headers['Authorization'] = "Bearer $key" }
  try {
    $models = Invoke-RestMethod -UseBasicParsing -TimeoutSec 10 -Uri "$base/models" -Headers $headers
    Ok "the proxy answers: $(@($models.data).Count) models"
  } catch {
    $status = $null
    try { $status = [int]$_.Exception.Response.StatusCode } catch {}
    if ($status -eq 401) { Fail 'the proxy refused the API key; copy it again from the proxy computer (menu > Show how to connect your apps)' }
    Fail "no answer from $base ($($_.Exception.Message)); check the address, that the proxy runs, and the firewall on that computer"
  }
  Step '3/3' 'OpenCode'
  $source = Get-Source
  # the image tools (MCP server) run on this computer: keep a copy that outlives the download
  $tools = if ($env:VENICE_WEB_TOOLS_DIR) { $env:VENICE_WEB_TOOLS_DIR } else { Join-Path $env:LOCALAPPDATA 'venice-web-proxy-images' }
  try {
    if (Test-Path $tools) { Remove-Item -LiteralPath $tools -Recurse -Force -ErrorAction Stop }
    New-Item -ItemType Directory -Force -Path $tools | Out-Null
    Copy-Item -LiteralPath (Join-Path $source 'src') -Destination $tools -Recurse -Force -ErrorAction Stop
    Copy-Item -LiteralPath (Join-Path $source 'package.json') -Destination $tools -Force -ErrorAction Stop
  } catch { Fail "could not copy the image tools to ${tools}: $($_.Exception.Message)" }
  $arguments = @((Join-Path $source 'src\sync.mjs'), '--base-url', $base, '--config', $OpenCodeConfig, '--mcp-script', (Join-Path $tools 'src\mcp-images.mjs'))
  if ($key) { $arguments += @('--api-key', $key) }
  if (-not $Interactive -or (AskYesNo 'Make a Venice model the OpenCode default?' $true)) { $arguments += '--default' }
  $code = Invoke-Node -Arguments $arguments
  if ($code -ne 0) { Fail 'could not write the OpenCode settings' }
  Write-Host ''
  Write-Host '  [ok] ' -ForegroundColor Green -NoNewline; Write-Host 'All done. Restart OpenCode and pick a venice-web model.' -ForegroundColor Green
  Dim "Image tools (generate_image, edit_image): $tools"
  Dim 'After the proxy is updated, run this command again so OpenCode learns new models and limits.'
}

function Show-Menu {
  $account = Get-Account
  Banner
  Write-Host ''
  if ($account) { Row 'Account' $account } else { Row 'Account' 'not signed in' 'Yellow' }
  $menuHost = Get-Setting 'VENICE_WEB_HOST'; if (-not $menuHost) { $menuHost = '127.0.0.1' }
  $menuPort = Get-Setting 'VENICE_WEB_PORT'; if (-not $menuPort) { $menuPort = '3456' }
  Row 'Address' "${menuHost}:$menuPort"
  $running = Wait-ProxyOnce
  if ($running) { Row 'Running' 'yes' 'Green' } else { Row 'Running' 'no' 'Yellow' }
  $autostart = Test-Autostart
  if ($autostart) { Row 'At sign-in' 'starts automatically' 'Green' } else { Row 'At sign-in' 'does not start' 'Yellow' }
  # asked once per menu, not at every return to it
  if (-not $script:UpdateState) { $script:UpdateState = Get-UpdateState }
  switch ($script:UpdateState) {
    'current' { Row 'Version' 'up to date' 'Green' }
    'available' {
      Write-Host ('   {0,-12}' -f 'Version') -ForegroundColor DarkGray -NoNewline
      Write-UpdateMark; Write-Host ' a new version is available: pick 10 to update' -ForegroundColor Yellow
    }
    'norecord' { Row 'Version' 'unknown: pick 10 to update once, then the menu tells you when a new version is out' 'Yellow' }
    default { Row 'Version' 'could not check for updates (no answer from GitHub)' 'DarkGray' }
  }
  Section 'Use it'
  Option '1' 'Show how to connect your apps'
  Option '2' 'Start, restart or stop the proxy'
  Option '3' 'Sign in again'
  Section 'Settings'
  Option '4' 'Change who can use it' '(this computer / other devices, port, API key)'
  Option '5' 'Choose which models your apps see' '(all, long-context only, or one by one)'
  Option '6' 'Set a system prompt' '(for apps that send none; every model or one by one)'
  if ($autostart) { Option '7' 'Stop starting it when I sign in to Windows' } else { Option '7' 'Start it automatically when I sign in to Windows' }
  Section 'Problems'
  Option '8' 'Diagnose a problem' '(signed out, blocked connection, not running...)'
  Option '9' 'Logs' '(view, log level, delete)'
  Section 'Maintenance'
  if ($script:UpdateState -eq 'available') {
    Write-Host '    10) ' -ForegroundColor Cyan -NoNewline; Write-Host 'Update to the latest version  ' -NoNewline
    Write-UpdateMark; Write-Host ' a new version is available' -ForegroundColor Yellow
  } else { Option '10' 'Update to the latest version' '(keeps the sign-in and the settings)' }
  Option '11' 'Uninstall'
  Write-Host ''
  Option '0' 'Quit'
  $script:SkipPause = $false
  switch (Ask 'Choose' '1') {
    '1' { Show-Details }
    '2' { Control-Proxy ($running -or [bool](Get-ProxyProcesses)) }
    '3' {
      $script:WentBack = $false
      $signedIn = Invoke-SignIn -CanGoBack
      if ($script:WentBack) { $script:SkipPause = $true } elseif ($signedIn) { Restart-Proxy }
    }
    '4' {
      $script:WentBack = $false
      Set-Settings $true -CanGoBack
      if ($script:WentBack) { $script:SkipPause = $true }
      else {
        if (-not (Test-Loopback $script:HostValue)) { Add-FirewallRule }
        Invoke-Sync; Restart-Proxy; Show-Details
      }
    }
    '5' {
      # straight to the console: it asks questions, and the menu's own output
      # is piped, which would hold back a prompt that has no line break yet
      Write-Host ''
      $chooserPath = Join-Path $InstallDir 'src\choose-models.mjs'
      $chooser = Start-Process -FilePath $script:NodeExe -ArgumentList @("`"$chooserPath`"") -NoNewWindow -Wait -PassThru
      # 0: saved; 3: "Back", nothing changed
      if ($chooser.ExitCode -eq 0) { Invoke-Sync; Restart-Proxy } elseif ($chooser.ExitCode -eq 3) { $script:SkipPause = $true }
    }
    '6' {
      Write-Host ''
      $setterPath = Join-Path $InstallDir 'src\set-system-prompt.mjs'
      if (-not (Test-Path $setterPath)) { Warn 'this needs the latest version: pick "Update to the latest version" first' }
      else {
        $setter = Start-Process -FilePath $script:NodeExe -ArgumentList @("`"$setterPath`"") -NoNewWindow -Wait -PassThru
        # 0: saved; 3: "Back", nothing changed
        if ($setter.ExitCode -eq 0) { Restart-Proxy } elseif ($setter.ExitCode -eq 3) { $script:SkipPause = $true }
      }
    }
    '7' {
      if ($autostart) { Disable-Autostart; Ok 'it no longer starts when you sign in to Windows (it keeps running until you stop it or sign out)' }
      else { Register-Autostart; Ok 'it starts automatically when you sign in to Windows' }
    }
    '8' {
      Invoke-Node -Arguments @((Join-Path $InstallDir 'src\doctor.mjs')) | Out-Null
      # a report to ask for help, with the private data taken out
      if ((Test-Path (Join-Path $InstallDir 'src\lib\report.mjs')) -and (AskYesNo 'Make a report to ask for help in a GitHub issue?' $false)) {
        Invoke-Node -Arguments @((Join-Path $InstallDir 'src\doctor.mjs'), '--report-only') | Out-Null
        $report = Join-Path $ConfigDir 'issue-report.md'
        if (Test-Path $report) {
          try { Get-Content $report -Raw -Encoding UTF8 | Set-Clipboard; Ok 'the report is copied: paste it into the issue with Ctrl+V' } catch { Dim "the report is in $report" }
          Start-Process 'https://github.com/Vednix/venice-web-proxy/issues/new/choose'
        }
      }
    }
    '9' {
      $logSettings = Join-Path $InstallDir 'src\log-settings.mjs'
      if (Test-Path $logSettings) {
        # view, log level, delete (its own submenu)
        Write-Host ''
        $logSetter = Start-Process -FilePath $script:NodeExe -ArgumentList @("`"$logSettings`"", '--log-file', "`"$LogFile`"") -NoNewWindow -Wait -PassThru
        # 0: log level changed; 3: "Back", no restart needed
        if ($logSetter.ExitCode -eq 0) { Restart-Proxy } elseif ($logSetter.ExitCode -eq 3) { $script:SkipPause = $true }
      }
      else { Show-Log }
    }
    '10' { Install-All $false $false; $script:UpdateState = $null }
    '11' {
      $removeData = Confirm-Uninstall
      if ($null -ne $removeData) {
        Remove-Proxy $removeData
        $script:CloseText = 'Uninstalled. Press Enter to close'
        $script:MenuDone = $true
        return
      }
    }
    '0' { $script:MenuDone = $true; $script:Quit = $true; return }
    default { return }
  }
  if ($script:SkipPause) { return }
  Write-Host ''
  Read-Host '  Press Enter to go back to the menu' | Out-Null
}

# Start, restart or stop, depending on whether it runs; "Back" skips the pause.
function Control-Proxy([bool]$Running) {
  if ($Running) {
    Section 'The proxy is running' 'Green'
    Option '1' 'Restart it' '(picks up new settings and a new sign-in)'
    Option '2' 'Stop it' '(your apps get no answer until you start it again)'
    Option '0' 'Back'
    switch (Ask 'Choose' '1') {
      '1' { Restart-Proxy }
      '2' { Stop-Proxy; Ok 'the proxy is stopped; your apps get no answer until you start it again' }
      default { $script:SkipPause = $true }
    }
  } else {
    Section 'The proxy is stopped' 'Yellow'
    Option '1' 'Start it'
    Option '0' 'Back'
    switch (Ask 'Choose' '1') {
      '1' { Restart-Proxy }
      default { $script:SkipPause = $true }
    }
  }
}

# Windows retries a refused connection for about a second; a quick TCP check
# first keeps the menu from pausing while the proxy is not running.
function Test-PortOpen([string]$Address, [int]$PortNumber) {
  $client = New-Object Net.Sockets.TcpClient
  try {
    $attempt = $client.BeginConnect($Address, $PortNumber, $null, $null)
    if (-not $attempt.AsyncWaitHandle.WaitOne(300)) { return $false }
    $client.EndConnect($attempt)
    return $true
  } catch { return $false } finally { $client.Close() }
}

function Wait-ProxyOnce {
  $portValue = Get-Setting 'VENICE_WEB_PORT'; if (-not $portValue) { $portValue = '3456' }
  if (-not (Test-PortOpen '127.0.0.1' ([int]$portValue))) { return $false }
  try { return ((Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 -Uri "http://127.0.0.1:$portValue/health").StatusCode -eq 200) } catch { return $false }
}

function Main {
  if ($ConnectTo) { Connect-OpenCode $ConnectTo; return }
  if ($Uninstall) { Get-NodeMajor | Out-Null; Remove-Proxy ([bool]$Purge); return }
  if ($Logs) { Show-Log; return }
  if ($Status) { Show-Details; return }
  # the code alone is not an install: without the settings file (a purge, a
  # half-finished uninstall) the questions have to be asked again
  $installed = (Test-Path (Join-Path $InstallDir 'src\proxy.mjs')) -and (Test-Path $EnvFile)
  $version = Read-InstalledVersion
  if ($version -and -not $env:VENICE_WEB_BRANCH) { $script:RepoBranch = $version.Branch }
  if ($installed) { Get-NodeMajor | Out-Null }
  if ($Update) { Install-All $false ([bool]$Login); return }
  $anyOption = $Public -or $ListenHost -or $Port -gt 0 -or $ApiKey -or $Login -or $Yes -or $SkipCheck -or $NoAutostart
  if ($installed -and $Interactive -and -not $anyOption) {
    # the menu stays open until "Quit": people expect to do several things in a row
    $script:MenuDone = $false
    do {
      try { Show-Menu | Out-Host }
      catch {
        Write-Host ''
        Write-Host "  error: $($_.Exception.Message)" -ForegroundColor Red
        Read-Host '  Press Enter to go back to the menu' | Out-Null
      }
    } until ($script:MenuDone)
    return
  }
  Install-All $true ([bool]$Login)
}

try {
  Main
} catch {
  Write-Host ''
  Write-Host "  error: $($_.Exception.Message)" -ForegroundColor Red
} finally {
  if ($script:TempDir -and (Test-Path $script:TempDir)) { Remove-Item $script:TempDir -Recurse -Force -ErrorAction SilentlyContinue }
}
# Opened from the Start menu shortcut: keep the window until Enter.
if ($PSCommandPath -and $Interactive -and $Host.Name -eq 'ConsoleHost' -and -not $script:Quit) { Write-Host ''; Read-Host "  $script:CloseText" | Out-Null }
