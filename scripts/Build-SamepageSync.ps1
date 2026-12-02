<#
.SYNOPSIS
Builds samepage Sync from a clean install and, optionally, installs it into a vault.

.DESCRIPTION
Runs the same gate every release must pass: `npm ci --ignore-scripts`, a clean
`npm audit`, lint, the unit tests and the production build. It then copies
main.js, manifest.json and styles.css to dist/<version>/ (the release assets)
and, with -Vault, into <vault>/.obsidian/plugins/<id>/.

Refuses to run with uncommitted changes, so a build always maps to a commit.

.PARAMETER Vault
Path of an Obsidian vault to install the build into. Reload Obsidian (or toggle
the plugin) afterwards.

.PARAMETER AllowDirty
Build even with uncommitted changes (local experiments only, never a release).

.EXAMPLE
./scripts/Build-SamepageSync.ps1 -Vault "$HOME/Documents/Campaign"
#>
[CmdletBinding()]
param(
	[string]$Vault,
	[switch]$AllowDirty
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Push-Location $root
try {
	if (-not $AllowDirty -and (git status --porcelain)) {
		throw 'Uncommitted changes: commit first (or pass -AllowDirty for a local experiment).'
	}

	function Invoke-Step([string]$Name, [scriptblock]$Command) {
		Write-Host "== $Name" -ForegroundColor Cyan
		& $Command
		if ($LASTEXITCODE -ne 0) { throw "$Name failed (exit $LASTEXITCODE)" }
	}

	Invoke-Step 'npm ci --ignore-scripts' { npm ci --ignore-scripts --no-fund }
	Invoke-Step 'npm audit' { npm audit }
	Invoke-Step 'lint' { npm run lint --silent }
	Invoke-Step 'unit tests' { npx jest --testPathIgnorePatterns=integration --testPathIgnorePatterns=e2e --silent }
	Invoke-Step 'build' { npm run build --silent }

	$manifest = Get-Content manifest.json -Raw | ConvertFrom-Json
	$assets = 'main.js', 'manifest.json', 'styles.css'
	$dist = Join-Path $root "dist/$($manifest.version)"
	New-Item -ItemType Directory -Force $dist | Out-Null
	Copy-Item $assets $dist -Force
	$commit = git rev-parse --short HEAD
	Write-Host "Built $($manifest.id) $($manifest.version) at $commit -> $dist" -ForegroundColor Green

	if ($Vault) {
		$obsidian = Join-Path $Vault '.obsidian'
		if (-not (Test-Path $obsidian)) { throw "$Vault is not an Obsidian vault (no .obsidian folder)" }
		$target = Join-Path $obsidian "plugins/$($manifest.id)"
		New-Item -ItemType Directory -Force $target | Out-Null
		Copy-Item $assets $target -Force
		Write-Host "Installed into $target. Reload Obsidian, then enable 'samepage Sync' under Community plugins." -ForegroundColor Green
	}
}
finally {
	Pop-Location
}
