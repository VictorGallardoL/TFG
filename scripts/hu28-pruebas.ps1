[CmdletBinding()]
param(
  [switch]$RepetirFallidas
)

$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$evidence = Join-Path $root '.agent-evidence'
$frontend = Join-Path $root 'frontend'
$expressPackage = Join-Path $root 'backend/node_modules/express/package.json'
$playwrightCli = Join-Path $frontend 'node_modules/@playwright/test/cli.js'
$fallosPath = Join-Path $evidence 'hu28-fallos.txt'
$runLog = Join-Path $evidence ("hu28-ejecucion-{0}.log" -f (Get-Date -Format 'yyyyMMdd-HHmmss'))

$casos = @(
  [pscustomobject]@{ Id = 'BUILD'; Tipo = 'build'; Ruta = '' }
  [pscustomobject]@{ Id = 'HU28-E01'; Tipo = 'playwright'; Ruta = 'tests/hu28-eficacia-lanzamiento.spec.mjs' }
  [pscustomobject]@{ Id = 'HU28-E02'; Tipo = 'playwright'; Ruta = 'tests/hu28-eficacia-lanzamiento.spec.mjs' }
  [pscustomobject]@{ Id = 'HU28-E03'; Tipo = 'playwright'; Ruta = 'tests/hu28-eficacia-lanzamiento.spec.mjs' }
  [pscustomobject]@{ Id = 'HU28-E04'; Tipo = 'playwright'; Ruta = 'tests/hu28-eficacia-lanzamiento.spec.mjs' }
  [pscustomobject]@{ Id = 'HU28-E05'; Tipo = 'playwright'; Ruta = 'tests/hu28-eficacia-lanzamiento.spec.mjs' }
  [pscustomobject]@{ Id = 'HU28-E06'; Tipo = 'playwright'; Ruta = 'tests/hu28-eficacia-lanzamiento.spec.mjs' }
  [pscustomobject]@{ Id = 'HU28-E07'; Tipo = 'playwright'; Ruta = 'tests/hu28-eficacia-lanzamiento.spec.mjs' }
  [pscustomobject]@{ Id = 'HU27-E01'; Tipo = 'playwright'; Ruta = 'tests/hu27-detalle-estadisticas.spec.mjs' }
  [pscustomobject]@{ Id = 'HU27-E02'; Tipo = 'playwright'; Ruta = 'tests/hu27-detalle-estadisticas.spec.mjs' }
  [pscustomobject]@{ Id = 'HU27-E03'; Tipo = 'playwright'; Ruta = 'tests/hu27-detalle-estadisticas.spec.mjs' }
  [pscustomobject]@{ Id = 'HU27-E04'; Tipo = 'playwright'; Ruta = 'tests/hu27-detalle-estadisticas.spec.mjs' }
  [pscustomobject]@{ Id = 'HU27-E05'; Tipo = 'playwright'; Ruta = 'tests/hu27-detalle-estadisticas.spec.mjs' }
  [pscustomobject]@{ Id = 'HU27-E06'; Tipo = 'playwright'; Ruta = 'tests/hu27-detalle-estadisticas.spec.mjs' }
  [pscustomobject]@{ Id = 'HU27-E07'; Tipo = 'playwright'; Ruta = 'tests/hu27-detalle-estadisticas.spec.mjs' }
  [pscustomobject]@{ Id = 'HU12-E02'; Tipo = 'playwright'; Ruta = 'tests/hu12-detalle-partido.spec.mjs' }
  [pscustomobject]@{ Id = 'HU12-E03'; Tipo = 'playwright'; Ruta = 'tests/hu12-detalle-partido.spec.mjs' }
  [pscustomobject]@{ Id = 'HU12-E14'; Tipo = 'playwright'; Ruta = 'tests/hu12-detalle-partido.spec.mjs' }
  [pscustomobject]@{ Id = 'HU26-E01'; Tipo = 'hu26'; Ruta = '' }
  [pscustomobject]@{ Id = 'HU26-E08'; Tipo = 'hu26'; Ruta = '' }
  [pscustomobject]@{ Id = 'HU26-E09'; Tipo = 'hu26'; Ruta = '' }
)

if ($RepetirFallidas) {
  if (-not (Test-Path -LiteralPath $fallosPath)) {
    throw "No existe el manifiesto de fallos: $fallosPath"
  }
  $idsSeleccionados = @(Get-Content -LiteralPath $fallosPath | Where-Object { -not [string]::IsNullOrWhiteSpace($_) } | Select-Object -Unique)
  if ($idsSeleccionados.Count -eq 0) {
    Write-Output 'No hay casos fallidos que repetir.'
    exit 0
  }
  $desconocidos = @($idsSeleccionados | Where-Object { $_ -notin $casos.Id })
  if ($desconocidos.Count -gt 0) {
    throw "El manifiesto contiene IDs no reconocidos: $($desconocidos -join ', ')"
  }
  $seleccion = @($casos | Where-Object { $_.Id -in $idsSeleccionados })
} else {
  $seleccion = $casos
}

if (-not (Test-Path -LiteralPath $frontend)) { throw "No se encuentra frontend: $frontend" }
if (-not (Test-Path -LiteralPath (Join-Path $frontend 'node_modules'))) { throw 'Faltan dependencias frontend. Instálalas antes de ejecutar el plan.' }
if (-not (Test-Path -LiteralPath (Join-Path $frontend 'node_modules/.bin/tsc.cmd'))) { throw 'No está disponible TypeScript en frontend/node_modules.' }
if (-not (Test-Path -LiteralPath $expressPackage)) { throw "Falta Express para las fixtures de HU-12/HU-27: $expressPackage" }
if (-not (Test-Path -LiteralPath $playwrightCli)) { throw "No se encuentra Playwright: $playwrightCli" }

$fallos = [System.Collections.Generic.List[string]]::new()
$resultados = [System.Collections.Generic.List[string]]::new()
$resultados.Add("HU-28 | base 16eea830f20479ca8178bb93b52284d88ff85ede | repetición selectiva=$RepetirFallidas")
Push-Location $frontend
try {
  foreach ($caso in $seleccion) {
    Write-Output "`n=== $($caso.Id) ==="
    if ($caso.Tipo -eq 'build') {
      & npm.cmd run build
    } elseif ($caso.Tipo -eq 'hu26') {
      & node.exe tests/hu26-runner.mjs "--only=$($caso.Id)"
    } else {
      & node.exe $playwrightCli test --config tests/playwright.config.mjs --project=chromium $caso.Ruta --grep $caso.Id
    }
    $codigo = $LASTEXITCODE
    $estado = if ($codigo -eq 0) { 'aprobado' } else { 'fallido' }
    $resultados.Add("$($caso.Id)`t$estado`tcode=$codigo")
    if ($codigo -ne 0) { $fallos.Add($caso.Id) }
  }
} finally {
  Pop-Location
}

[System.IO.File]::WriteAllLines($fallosPath, $fallos, [System.Text.UTF8Encoding]::new($false))
[System.IO.File]::WriteAllLines($runLog, $resultados, [System.Text.UTF8Encoding]::new($false))
Write-Output "`nFallos seleccionables guardados en: $fallosPath"
Write-Output "Resumen de esta ejecución: $runLog"
if ($fallos.Count -gt 0) { exit 1 }
