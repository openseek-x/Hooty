# 在 MSIX 演练签名前，从干净的发布目录制作解压版。窗口测试直接使用该 ZIP 的解压结果。
#Requires -Version 7.0
param(
  [Parameter(Mandatory)] [ValidateSet('x64','arm64')] [string]$Arch,
  [Parameter(Mandatory)] [ValidatePattern('^\d+\.\d+\.\d+$')] [string]$Version
)
$ErrorActionPreference = 'Stop'
$root = Join-Path $env:RUNNER_TEMP 'Hooty'
$app = Join-Path $root 'app'
$exe = Join-Path $app 'Pi.exe'
if ((Get-AuthenticodeSignature -LiteralPath $exe).Status -ne 'NotSigned') {
  throw 'Expected the original unsigned executable before signing rehearsal'
}
$info = (Get-Item -LiteralPath $exe).VersionInfo
if ("$($info.FileMajorPart).$($info.FileMinorPart).$($info.FileBuildPart)" -ne $Version) {
  throw "Wrong executable version: $($info.FileVersion)"
}
$path = Join-Path $root "Hooty-$Version-windows-$Arch.zip"
$zip = [IO.Compression.ZipFile]::Open($path, [IO.Compression.ZipArchiveMode]::Create)
try {
  foreach ($file in Get-ChildItem -Recurse -File -Force -LiteralPath $app) {
    if ($file.Extension -eq '.pdb') { continue }
    $name = [IO.Path]::GetRelativePath($app, $file.FullName).Replace('\', '/')
    if ($name -eq 'Pi.exe') { $name = 'Hooty.exe' }
    if ($name -eq 'Pi.pri') { $name = 'Hooty.pri' }
    [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $file.FullName, "Hooty/$name")
  }
  $writer = [IO.StreamWriter]::new($zip.CreateEntry('Hooty/version.txt').Open())
  try { $writer.WriteLine($Version) } finally { $writer.Dispose() }
} finally {
  $zip.Dispose()
}
[IO.Compression.ZipFile]::ExtractToDirectory($path, "$root\extracted")
if ((Get-FileHash -LiteralPath "$root\extracted\Hooty\Hooty.exe").Hash -ne (Get-FileHash -LiteralPath $exe).Hash) {
  throw 'Portable executable differs from the build'
}
