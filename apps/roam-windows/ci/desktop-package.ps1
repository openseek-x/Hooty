# 在一次性的 Windows runner 上签名，实装通过后才产生可上传的文件。
#Requires -Version 7.0
param(
  [Parameter(Mandatory)] [ValidateSet('x64','arm64')] [string]$Arch,
  [Parameter(Mandatory)] [ValidatePattern('^\d+\.\d+\.\d+$')] [string]$Version,
  [Parameter(Mandatory)] [version]$PackageVersion
)
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:HOOTY_RUNNER -ne 'github-hosted' -or !$IsWindows) {
  throw 'Only for disposable GitHub-hosted Windows runners'
}
if ($env:HOOTY_DESKTOP_RELEASE -notin 'mac-only','portable','public') { throw 'Unknown desktop release' }
$release = $env:GITHUB_REF -eq 'refs/heads/main' -and $env:GITHUB_EVENT_NAME -in 'push','workflow_dispatch' -and $env:HOOTY_DESKTOP_RELEASE -eq 'public'
$variant = if ($release) { 'public' } else { 'dev' }
$tools = Join-Path $PSScriptRoot '..\Package'
. "$tools\variant.ps1"
$own = Variant $variant
$root = Join-Path $env:RUNNER_TEMP 'Hooty'
$app = Join-Path $root 'app'
$exe = Join-Path $app 'Pi.exe'
$trust = $null
$cert = $null

function New-Bundle([version]$Number) {
  $dir = Join-Path $root "msix-$Number"
  if (Test-Path -LiteralPath $dir) { throw "Output already exists: $dir" }
  & "$tools\pack.ps1" -Publish $app -Variant $variant -Version "$Number" -Publisher $cert.Subject -Out $dir | Out-Host
  $path = Join-Path $dir "$($own.File)_$Number.msixbundle"
  & "$tools\sign.ps1" -Path $path -Thumbprint $cert.Thumbprint | Out-Host
  Assert-Signature $path
  $path
}

function Assert-Signature([string]$Path) {
  $signature = Get-AuthenticodeSignature -LiteralPath $Path
  if ($signature.SignerCertificate.Thumbprint -ne $cert.Thumbprint -or !$signature.TimeStamperCertificate) {
    throw "Unexpected signer or missing timestamp: $Path"
  }
  # 测试证书只作为此机器的受信任发布者，不加入受信任根。正式证书必须通过系统信任校验。
  if ($release -and $signature.Status -ne 'Valid') { throw "Invalid signature: $Path ($($signature.Status))" }
}

try {
  try {
    if ($release) {
      if (!$env:WINDOWS_PFX_BASE64 -or !$env:WINDOWS_PFX_PASSWORD -or !$env:WINDOWS_PUBLISHER) {
        throw 'Configure WINDOWS_PFX_BASE64, WINDOWS_PFX_PASSWORD and WINDOWS_PUBLISHER before releasing'
      }
      $pfx = Join-Path $root 'signing.pfx'
      try {
        [IO.File]::WriteAllBytes($pfx, [Convert]::FromBase64String($env:WINDOWS_PFX_BASE64))
        $password = ConvertTo-SecureString $env:WINDOWS_PFX_PASSWORD -AsPlainText -Force
        $cert = Import-PfxCertificate -FilePath $pfx -CertStoreLocation Cert:\CurrentUser\My -Password $password
      } finally {
        $env:WINDOWS_PFX_BASE64 = $env:WINDOWS_PFX_PASSWORD = $null
        if (Test-Path -LiteralPath $pfx) { Remove-Item -LiteralPath $pfx }
      }
      if (!$cert.HasPrivateKey -or $cert.Subject -cne $env:WINDOWS_PUBLISHER -or $cert.Subject -eq $cert.Issuer) {
        throw 'Expected a non-self-signed Windows signing certificate for WINDOWS_PUBLISHER'
      }
    } else {
      $cert = New-SelfSignedCertificate -Type Custom -Subject 'CN=Hooty CI' -KeyUsage DigitalSignature -KeyExportPolicy NonExportable -CertStoreLocation Cert:\CurrentUser\My -TextExtension @('2.5.29.37={text}1.3.6.1.5.5.7.3.3','2.5.29.19={text}')
      $cer = Join-Path $root 'test.cer'
      Export-Certificate -Cert $cert -FilePath $cer | Out-Null
      $trust = Import-Certificate -FilePath $cer -CertStoreLocation Cert:\LocalMachine\TrustedPeople
    }

    $env:HOOTY_PACKAGE_PUBLISHER = $cert.Subject
    & "$tools\sign.ps1" -Path $exe -Thumbprint $cert.Thumbprint
    Assert-Signature $exe
    if (!$release) {
      # 同一份程序用前一分钟的版本先装一次，只测试 MSIX 升级机制。正式证书不签模拟旧版。
      $minute = [datetime]::new($PackageVersion.Major, [math]::Floor($PackageVersion.Minor / 100), ($PackageVersion.Minor % 100), [math]::Floor($PackageVersion.Build / 100), ($PackageVersion.Build % 100), 0).AddMinutes(-1)
      $previous = '{0}.{1}.{2}.0' -f $minute.Year, ($minute.Month * 100 + $minute.Day), ($minute.Hour * 100 + $minute.Minute)
      $env:HOOTY_PREVIOUS_BUNDLE = New-Bundle $previous
    }
    $env:HOOTY_BUNDLE = New-Bundle $PackageVersion
  } finally {
    if ($cert) { Remove-Item -LiteralPath "Cert:\CurrentUser\My\$($cert.Thumbprint)" -DeleteKey -Force }
  }

  $env:PI_APP = $exe
  $env:HOOTY_PACKAGE_NAME = $own.Name
  $env:HOOTY_PACKAGE_VERSION = "$PackageVersion"
  $env:HOOTY_INSTALL_LOG = "$root\install.log"
  dotnet test "$PSScriptRoot\..\Pi.UITests" --no-restore --filter 'TestCategory=HootyInstall' `
    --logger 'console;verbosity=normal' --logger 'trx;LogFileName=install.trx' --results-directory "$root\results" `
    --blame-hang-timeout 12m --blame-hang-dump-type none
  if (Test-Path -LiteralPath $env:HOOTY_INSTALL_LOG) { Get-Content -LiteralPath $env:HOOTY_INSTALL_LOG }
  if ($LASTEXITCODE) { throw "MSIX test failed ($LASTEXITCODE)" }
  $result = [xml](Get-Content -Raw -LiteralPath "$root\results\install.trx")
  if ($result.TestRun.ResultSummary.Counters.passed -ne '1') { throw 'The MSIX test did not pass' }
  $out = New-Item -ItemType Directory -Path "$root\artifacts"
  # 解压版只上传窗口测试前生成的原始 ZIP，测试签名的程序和 MSIX 均留在 runner。
  if ($env:HOOTY_DESKTOP_RELEASE -eq 'portable') {
    $name = "Hooty-$Version-windows-$Arch.zip"
    $source = Join-Path $root $name
  } else {
    $name = "$($own.File)-$Version-windows-$Arch.msixbundle"
    $source = $env:HOOTY_BUNDLE
  }
  $asset = Join-Path $out $name
  Move-Item -LiteralPath $source -Destination $asset
  $digest = (Get-FileHash -Algorithm SHA256 -LiteralPath $asset).Hash.ToLowerInvariant()
  "$digest  $name" | Set-Content -Encoding ascii -LiteralPath "$asset.sha256"
  Write-Host "Verified $name ($PackageVersion) SHA256 $digest"
} finally {
  if ($trust) { Remove-Item -LiteralPath "Cert:\LocalMachine\TrustedPeople\$($trust.Thumbprint)" }
}
