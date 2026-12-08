# Git Flow y parches
El humano mantiene `main`, `develop` y `feature/HU-XX-descripcion`. La copia de trabajo se obtiene del commit concreto de `develop`; no se usa un sandbox anterior con cambios sin aceptar. El agente no crea PR, merge, push ni commit.

## Exportación desde sandbox
Mantén HEAD fijo. Inspecciona `git status --short --untracked-files=all`. Para cada fichero nuevo aprobado usa `git add -N -- <ruta>` (intent-to-add local; no es un commit). No uses `git add .`. Exporta exclusivamente rutas funcionales de la HU con `git diff --binary --full-index HEAD --output=.agent-evidence/cambios_propuestos.diff -- <rutas>`; sustituye `<rutas>` por archivos concretos, incluidos nuevos y eliminados. No uses redirección de PowerShell para crear parches (puede cambiar codificación). Calcula `Get-FileHash .agent-evidence/cambios_propuestos.diff -Algorithm SHA256`. Revisa contenido, archivos y secretos; no incluyas evidencia ni artefactos generados.

Tras pruebas y revisión, exporta `cambios_finales.diff` de forma equivalente con todas las rutas aprobables (funcionales, pruebas y documentación). Verifica que cambios fuera del parche no son necesarios. Conserva el diff funcional aprobado y su hash; si varía el código funcional, vuelve a pedir aprobación. Para verificar aplicabilidad, usa una copia limpia del mismo commit dentro del área autorizada y `git apply --check` con el parche final. Si no puedes comprobarlo, indícalo.

## Integración (solo desarrollador)
Con el original limpio, verifica `develop` y su commit. Si no coincide con la base del parche, no lo apliques a ciegas: actualiza sandbox o resuelve y repite revisión/pruebas. Crea rama feature desde develop, ejecuta `git apply --check <parche>` y luego `git apply <parche>`. Revisa `git status` y `git diff`, ejecuta pruebas y crea el commit, push y PR hacia develop manualmente. El humano decide merge tras CI y aceptación. Cierra la HU después del merge. Nunca copies `.git`, credenciales o evidencias al original.
