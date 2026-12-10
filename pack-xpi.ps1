# 打包脚本：从 src/ 源码目录生成规范 xpi（Zotero 7 / 10）。
# 用法：pwsh -NoProfile -File pack-xpi.ps1
# 产物输出到 release/ 目录；xpi 不进版本库，随 GitHub Release 分发。
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$srcDir = Join-Path $root 'src'
$releaseDir = Join-Path $root 'release'
New-Item -ItemType Directory -Path $releaseDir -Force | Out-Null

$entries = @(
  'manifest.json',
  'bootstrap.js',
  'prefs.js',
  'chrome.manifest',
  'content/prefs.js',
  'content/prefs.xhtml',
  'content/seeds.js',
  'content/progress.xhtml',
  'content/progress.js',
  'content/icons/litbridge.svg',
  'defaults/preferences/defaults.js',
  'locale/en-US/lit-pipeline.ftl',
  'locale/zh-CN/lit-pipeline.ftl'
)

Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

$out = Join-Path $releaseDir 'zotero-scholarread-assist@threenoboy.github.io.xpi'
if (Test-Path $out) { Remove-Item $out -Force }

$zip = [System.IO.Compression.ZipFile]::Open($out, [System.IO.Compression.ZipArchiveMode]::Create)
try {
  foreach ($rel in $entries) {
    $src = Join-Path $srcDir ($rel -replace '/', '\')
    if (-not (Test-Path $src)) { throw "missing source file: $rel" }
    $entry = $zip.CreateEntry($rel, [System.IO.Compression.CompressionLevel]::Optimal)
    $es = $entry.Open()
    $fs = [System.IO.File]::OpenRead($src)
    $fs.CopyTo($es)
    $fs.Close(); $es.Close()
  }
} finally {
  $zip.Dispose()
}
Write-Output ("packed: " + (Get-Item $out).Length + " bytes -> " + $out)