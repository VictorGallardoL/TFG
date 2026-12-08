# Instalación en Windows — Codex + T3

1. En PowerShell, ejecuta `git -C "D:\WebTFG\TFG\frontend" rev-parse --show-toplevel` (ajusta la ruta si cambió). Copia el contenido del ZIP a la raíz devuelta, no a una carpeta extra. Si ya hay AGENTS.md, .codex/config.toml o documentación, combina manualmente; no sustituyas contenido aprobado. Revisa y versiona las instrucciones en develop tú mismo.
2. Cierra sesiones anteriores de Codex. Prepara una copia por HU con `scripts/Nuevo-Sandbox.ps1` o sigue el procedimiento manual del apartado siguiente. No abras el original en T3 para implementar.
3. En T3 añade la carpeta `repo` de la copia como proyecto, selecciona Codex, restringe permisos al workspace y desactiva acceso no necesario. Usa aislamiento adicional (VM/cuenta dedicada) si necesitas garantizar que el original no es accesible. No concedas acceso total. Si Codex requiere confiar en el proyecto para cargar configuración local, confía solo tras revisar los archivos y el sandbox; confianza no equivale a acceso total.
4. Abre un hilo nuevo desde la raíz de la copia y pega el contenido de `templates/VERIFICACION_INICIAL.md`. Comprueba que reconoce instrucciones y agentes reales. Después pega el bloque de inicio de `templates/PROMPT_ORQUESTADOR.md` completado. Si T3 no tiene delegación nativa, Codex puede usar la suya si está disponible; si ninguna existe, no simular.
5. Revisa el diff funcional y envía la aprobación explícita solo si es correcto. Revisa pruebas y diff final; integra manualmente según docs/git-workflow.md.

## Crear copia manualmente (ejemplo)
Desde PowerShell, con original limpio y archivos de instrucciones ya versionados en develop:
```powershell
$repo = git -C 'D:\WebTFG\TFG\frontend' rev-parse --show-toplevel
$dest = 'D:\WebTFG\TFG-sandboxes\HU-XX\repo'
git clone --no-local --single-branch --branch develop -- $repo $dest
# Si falla algún comando, no sigas.
git -C $dest remote remove origin
git -C $dest rev-parse HEAD
Add-Content -LiteralPath (Join-Path $dest '.git/info/exclude') -Value '/.agent-evidence/' -Encoding ascii
New-Item -ItemType Directory -Path (Join-Path $dest '.agent-evidence') -Force
git -C $dest status --short
git -C $dest remote -v
```
Comprueba que el destino no existe antes de clonar, que HEAD coincide con develop y que no hay remotos. El script incluido automatiza estas comprobaciones básicas. No copia archivos ignorados del original: crea configuraciones de prueba separadas si hacen falta. Un clon independiente no es un límite de permisos.

## Referencias técnicas
- https://learn.chatgpt.com/docs/agent-configuration/agents-md
- https://learn.chatgpt.com/docs/agent-configuration/subagents
- https://github.com/pingdotgg/t3code/blob/main/packages/provider-core/src/server/orchestrationInstructions.ts

La configuración TOML usa agentes de proyecto de Codex; no fija modelo. La sesión principal es el orquestador y no necesita registrarse como subagente. No se ha comprobado la versión de T3 instalada ni el repo local; los contratos REST, UML y tecnologías concretas deberán cotejarse con los documentos reales.
