# 在 Windows 上构建完整客户端。未签名时直接运行 app\Pi.exe，MSIX 只用于检查打包结果。
#Requires -Version 7.0
param(
  [Parameter(Mandatory)] [ValidateSet('x64', 'arm64')] [string]$Arch,
  [Parameter(Mandatory)] [string]$Out,
  [ValidateSet('dev', 'public')] [string]$Variant = 'dev',
  [string]$Archives,
  [ValidatePattern('^\d+\.\d+\.\d+$')] [string]$ProductVersion,
  [ValidatePattern('^[0-9a-fA-F]{40}$')] [string]$Thumbprint,
  [switch]$AppOnly,
  [switch]$Portable
)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\pe.ps1"
. "$PSScriptRoot\variant.ps1"
$Out = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Out)
if (Test-Path -LiteralPath $Out) { throw "Output already exists: $Out" }
if (-not $IsWindows) { throw 'WinUI and MSIX require Windows' }
$Arch = $Arch.ToLowerInvariant()
$Variant = $Variant.ToLowerInvariant()
$publisher = if ($Thumbprint) { (Get-Item -LiteralPath "Cert:\CurrentUser\My\$Thumbprint").Subject } else { 'CN=Hooty' }
$extra = @()
if ($Archives) { $extra = @('--archives', (Resolve-Path -LiteralPath $Archives).ProviderPath) }
$platform = if ($Arch -eq 'arm64') { 'ARM64' } else { 'x64' }
$properties = @()
if ($ProductVersion) { $properties += "-p:Version=$ProductVersion" }
if ($Portable) { $properties += '-p:HootyPortable=true' }
$now = [datetime]::UtcNow
$version = '{0}.{1}.{2}.0' -f $now.Year, ($now.Month * 100 + $now.Day), ($now.Hour * 100 + $now.Minute)
$own = Variant $Variant
[void](New-Item -ItemType Directory -Path $Out)
$app = Join-Path $Out 'app'
$runtime = Join-Path $app 'runtime'
$msix = Join-Path $Out 'msix'

Push-Location "$PSScriptRoot\.."
try {
  dotnet publish Pi\Pi.csproj -c Release -r "win-$Arch" "-p:Platform=$platform" -p:PiStandIn=false @properties -o $app
  if ($LASTEXITCODE) { throw "dotnet publish failed ($LASTEXITCODE)" }
  if (Test-Path -LiteralPath "$app\StandIn") { throw 'Stand-in pages in Hooty' }
  Set-Location ..\..
  npm.cmd run windows:runtime -- --arch $Arch --out $runtime @extra
  if ($LASTEXITCODE) { throw "windows:runtime failed ($LASTEXITCODE)" }
} finally {
  Pop-Location
}

# 不让交叉构建误带宿主机程序。浏览器使用固定的 win64 版本。
foreach ($file in @(
  "$app\Pi.exe",
  "$runtime\node.exe",
  "$runtime\node_modules\@esbuild\win32-$Arch\esbuild.exe",
  "$runtime\node_modules\@earendil-works\pi-env\bin\pi-env-windows-$Arch\pi-env.exe"
)) {
  if ((Architecture $file) -ne $Arch) { throw "Expected $Arch in $file" }
}
if ((Architecture "$runtime\chromium\chrome-headless-shell.exe") -ne 'x64') { throw 'Expected win64 Chromium' }

# CI 先运行未打包窗口测试，签名步骤不再重建已经验证的程序。
if ($AppOnly) { return }
# 只向本次构建新建的目录写入。没有正式更新源，不生成 App Installer 订阅。
if ($Thumbprint) { & "$PSScriptRoot\sign.ps1" -Path "$app\Pi.exe" -Thumbprint $Thumbprint }
& "$PSScriptRoot\pack.ps1" -Publish $app -Variant $Variant -Version $version -Publisher $publisher -Out $msix
$bundle = Join-Path $msix "$($own.File)_$version.msixbundle"
if ($Thumbprint) { & "$PSScriptRoot\sign.ps1" -Path $bundle -Thumbprint $Thumbprint }
Get-Item -LiteralPath $bundle
