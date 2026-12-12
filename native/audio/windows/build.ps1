[CmdletBinding()]
param([switch]$Verify)
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$work = Join-Path $root '.tools'
$bin = Join-Path (Split-Path -Parent $root) 'out\win32-x64'
foreach ($directory in @($work, $bin)) {
    New-Item -ItemType Directory -Force -Path $directory | Out-Null
}

# Use only the MSVC installation registered on this host. Initialize its
# environment here, without editing the user's PATH or requiring a VS shell.
$vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
$vs = & $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if (!$vs) { throw 'MSVC x64 build tools and Windows SDK 10.0.19041 or newer are required.' }
$env:FRAMECUE_VCVARS = Join-Path $vs 'VC\Auxiliary\Build\vcvars64.bat'
$env:Path = (Split-Path -Parent $vswhere) + ';' + $env:Path
$variables = & "$env:SystemRoot\System32\cmd.exe" /d /s /c 'call "%FRAMECUE_VCVARS%" >nul && set'
if ($LASTEXITCODE -ne 0) { throw 'Unable to initialize the native build environment.' }
foreach ($line in $variables) {
    if ($line -match '^([a-zA-Z0-9_().-]+)=(.*)$') {
        [Environment]::SetEnvironmentVariable($Matches[1], $Matches[2], 'Process')
    }
}
$cl = Join-Path $env:VCToolsInstallDir 'bin\Hostx64\x64\cl.exe'
$flags = @(
    '/nologo', '/std:c++17', '/EHsc', '/W4', '/utf-8', '/MT', '/O2', '/guard:cf', '/permissive-',
    '/DUNICODE', '/D_UNICODE', '/DWIN32_LEAN_AND_MEAN', '/DNOMINMAX', '/D_WIN32_WINNT=0x0A00',
    '/DNTDDI_VERSION=NTDDI_WIN10_VB'
)
$link = @('/link','/INCREMENTAL:NO','/OPT:REF','/OPT:ICF','/DYNAMICBASE','/NXCOMPAT','/guard:cf')
Push-Location -LiteralPath $work
try {
    $out = Join-Path $bin 'framecue-audio.exe'
    & $cl @flags "/Fe:$out" ..\main.cpp ..\programs.cpp ..\loopback.cpp @link Ole32.lib Mmdevapi.lib Version.lib User32.lib
    if ($LASTEXITCODE -ne 0) { throw 'Framecue audio helper build failed.' }
    Write-Output $out
    if ($Verify) {
        & $cl @flags '/Fe:framecue-tone.exe' ..\tests\tone.cpp @link Winmm.lib
        if ($LASTEXITCODE -ne 0) { throw 'Test tone build failed.' }
        & node ..\tests\verify.mjs
        if ($LASTEXITCODE -ne 0) { throw 'Process loopback checks failed.' }
    }
} finally {
    Pop-Location
}
