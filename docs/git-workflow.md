# Git Flow y parches

El humano mantiene `main`, `develop` y `feature/HU-XX-descripcion`. La copia de trabajo parte del commit concreto de `develop`; no se reutiliza un sandbox con cambios sin aceptar. El agente no crea ramas, commits, pull requests, merges ni push.

## Exportación desde sandbox

Mantén HEAD fijo e inspecciona `git status --short --untracked-files=all`. Para cada archivo nuevo aprobado usa `git add -N -- <ruta>` (intent-to-add local; no es un commit). No uses `git add .`. Exporta rutas concretas aprobadas, incluidas las nuevas y eliminadas, con:

```powershell
git diff --binary --full-index HEAD --output=.agent-evidence/cambios_propuestos.diff -- <rutas>
Get-FileHash .agent-evidence/cambios_propuestos.diff -Algorithm SHA256
```

La primera entrega contiene solo el cambio de la HU. En historias funcionales abarca código funcional; en historias exclusivamente documentales o de proceso, solo metodología/configuración acordada. No incluye informes, pruebas nuevas ni evidencias. Revisa archivos, contenido y secretos. No uses redirección de PowerShell para crear parches, pues puede alterar la codificación.

Tras pruebas y revisión, exporta `cambios_finales.diff` de forma equivalente con todas las rutas aprobables (código, pruebas y documentación). Verifica que cambios fuera del parche no son necesarios. Conserva el diff funcional aprobado y su hash; si varía el código funcional, vuelve a solicitar aprobación. Comprueba la aplicabilidad sobre una copia limpia del mismo commit dentro del área autorizada con `git apply --check` o equivalente documentado. No cambies el índice original del desarrollador.

## Integración (solo desarrollador)

Con el original limpio, verifica `develop` y que su commit coincida con la base del parche. Si no coincide, no lo apliques a ciegas: actualiza el sandbox o resuelve el desajuste y repite revisiones necesarias. El desarrollador crea la rama feature, ejecuta `git apply --check <parche>` y luego `git apply <parche>`, revisa estado/diff, ejecuta CI y decide commit, push, pull request, merge y cierre. Nunca copies `.git`, credenciales o evidencias al original.
