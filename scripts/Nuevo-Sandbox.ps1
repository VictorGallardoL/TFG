[CmdletBinding()]
param(
    [Parameter(Mandatory=$true)][string]$Repositorio,
    [Parameter(Mandatory=$true)][ValidatePattern('^HU-[0-9]+(?:-[a-zA-Z0-9-]+)?$')][string]$Historia,
    [string]$CarpetaSandboxes = 'D:\WebTFG\TFG-sandboxes'
)
$ErrorActionPreference = 'Stop'
function Invoke-GitChecked {
    & git @args
    if ($LASTEXITCODE -ne 0) { throw "Git fallo (codigo $LASTEXITCODE)." }
}
$repo = [string](Invoke-GitChecked -C $Repositorio rev-parse --show-toplevel)
$repo = [IO.Path]::GetFullPath($repo)
$dest = [IO.Path]::GetFullPath((Join-Path (Join-Path $CarpetaSandboxes $Historia) 'repo'))
$sep = [IO.Path]::DirectorySeparatorChar
if ($dest.Equals($repo, [StringComparison]::OrdinalIgnoreCase) -or $dest.StartsWith($repo.TrimEnd($sep) + $sep, [StringComparison]::OrdinalIgnoreCase)) { throw 'El destino debe estar fuera del original.' }
if (Test-Path -LiteralPath $dest) { throw 'El destino ya existe. Usa una copia nueva.' }
$status = @(Invoke-GitChecked -C $repo status --porcelain)
if ($status.Count -gt 0) { throw 'El original tiene cambios sin guardar. Revisa antes de continuar.' }
$base = [string](Invoke-GitChecked -C $repo rev-parse --verify refs/heads/develop)
foreach ($f in @('AGENTS.md','agents/orchestrator.md','.codex/config.toml','docs/sandbox-policy.md')) {
    Invoke-GitChecked -C $repo cat-file -e "${base}:$f"
}
New-Item -ItemType Directory -Path (Split-Path -Parent $dest) -Force | Out-Null
Invoke-GitChecked clone --no-local --single-branch --branch develop -- $repo $dest
Invoke-GitChecked -C $dest remote remove origin
if (([string](Invoke-GitChecked -C $dest rev-parse HEAD)) -ne $base) { throw 'El commit base no coincide.' }
if (@(Invoke-GitChecked -C $dest remote).Count -gt 0) { throw 'El sandbox conserva remotos.' }
Add-Content -LiteralPath (Join-Path $dest '.git/info/exclude') -Value '/.agent-evidence/' -Encoding ascii
New-Item -ItemType Directory -Path (Join-Path $dest '.agent-evidence') -Force | Out-Null
Invoke-GitChecked -C $dest check-ignore .agent-evidence/estado.md | Out-Null
if (@(Invoke-GitChecked -C $dest status --porcelain).Count -gt 0) { throw 'La copia no esta limpia.' }
Write-Host "Sandbox: $dest"
Write-Host "Commit base: $base"
Write-Host 'Abre solo esta carpeta en T3/Codex con permisos restringidos. El clon no es una frontera de seguridad.'
