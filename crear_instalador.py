r"""Crea el instalador para compartir (%LOCALAPPDATA%\LunaAI-build\LunaAI-Setup-x.y.z.exe).

Junta en %LOCALAPPDATA%\LunaAI-build\LunaAI todo lo necesario para que funcione en otro PC sin instalar nada:
  - el panel (Luna AI.exe), bot.js con sus librerías, la voz, el orbe y TikTok,
  - Node.js y Python portátiles (runtime/), con las librerías de Python ya instaladas.
NO incluye tus datos: .env (claves), memoria, sesión de Microsoft ni tu skin.

Uso:  py -3.13 crear_instalador.py        (necesita NSIS 3 para el Setup.exe final: winget install NSIS.NSIS)

NSIS tiene licencia zlib: libre también para uso comercial, sin pagar ni poner avisos en el instalador.
"""
import hashlib
import os
import re
import shutil
import subprocess
import sys
import urllib.request
import zipfile
from pathlib import Path

RAIZ = Path(__file__).resolve().parent
# Fuera de OneDrive: la sincronización bloquea archivos y subiría a la nube ~1 GB de temporales.
TRABAJO = Path(os.environ.get("LOCALAPPDATA", RAIZ)) / "LunaAI-build"
DIST = TRABAJO / "LunaAI"
CACHE = TRABAJO / "descargas"
# La versión se lee del panel (una sola fuente).
VERSION_APP = re.search(r'^VERSION = "([^"]+)"', (RAIZ / "panel_luna.py").read_text(encoding="utf-8"), re.M).group(1)
NODE_VERSION = "v24.22.1"
PY = sys.version_info  # el Python embebido debe ser exactamente esta versión (las librerías se copian de aquí)
PY_VERSION = f"{PY.major}.{PY.minor}.{PY.micro}"
AGENTE = {"User-Agent": "luna-ai-builder"}


def paso(texto):
    print(f"\n=== {texto}", flush=True)


def descargar(url, destino):
    if destino.exists():
        return destino
    destino.parent.mkdir(parents=True, exist_ok=True)
    print(f"  descargando {url}")
    with urllib.request.urlopen(urllib.request.Request(url, headers=AGENTE), timeout=120) as r:
        destino.write_bytes(r.read())
    return destino


def sha256(ruta):
    return hashlib.sha256(ruta.read_bytes()).hexdigest()


def copiar_arbol(origen, destino, ignorar=()):
    shutil.copytree(origen, destino, ignore=shutil.ignore_patterns(*ignorar), dirs_exist_ok=True)


# ------------------------------------------------------------------ 1. panel
def panel():
    paso("Panel (Luna AI.exe)")
    trabajo = CACHE / "pyinstaller"
    subprocess.run([sys.executable, "-m", "PyInstaller", "--noconfirm", "--onefile", "--windowed", "--name", "Luna AI",
                    "--icon", str(RAIZ / "recursos" / "luna.ico"),
                    "--add-data", f"{RAIZ / 'recursos' / 'luna.ico'};recursos",
                    "--add-data", f"{RAIZ / 'recursos' / 'luna.png'};recursos",
                    "--hidden-import", "websockets.sync.client",
                    "--distpath", str(DIST), "--workpath", str(trabajo / "build"), "--specpath", str(trabajo),
                    str(RAIZ / "panel_luna.py")], check=True, capture_output=True)


# ------------------------------------------------------------------ 2. archivos del proyecto
def archivos():
    paso("Archivos del proyecto (sin tus datos)")
    bot = DIST / "bot-minecraft"
    bot.mkdir(parents=True, exist_ok=True)
    for f in ("bot.js", "package.json"):
        shutil.copy2(RAIZ / "bot-minecraft" / f, bot / f)
    # Los datos de cada versión de Minecraft Bedrock (369 MB) no se usan: el bot es solo para Java y se cargan
    # bajo demanda. bedrock/common sí se lee al arrancar (minecraft-data), así que se conserva.
    print("  copiando node_modules…")
    copiar_arbol(RAIZ / "bot-minecraft" / "node_modules", bot / "node_modules", ignorar=(".cache", ".pnpm-debug.log"))
    bedrock = bot / "node_modules" / "minecraft-data" / "minecraft-data" / "data" / "bedrock"
    for carpeta in bedrock.iterdir():
        if carpeta.is_dir() and carpeta.name != "common":
            shutil.rmtree(carpeta)

    voz = DIST / "sentidos-voz"
    voz.mkdir(exist_ok=True)
    for f in ("sentidos.py", "voice_orb.py", "tiktok_luna.py", "probar_voz.py", "requirements.txt"):
        shutil.copy2(RAIZ / "sentidos-voz" / f, voz / f)

    rec = DIST / "recursos"
    rec.mkdir(exist_ok=True)
    for f in ("luna.ico", "luna.png", "yape_qr.png"):  # la skin personal (skin_luna.png) no se reparte
        if (RAIZ / "recursos" / f).exists():
            shutil.copy2(RAIZ / "recursos" / f, rec / f)
    shutil.copy2(RAIZ / "LICENSE", DIST / "LICENSE")
    shutil.copy2(RAIZ / "TERMINOS.txt", DIST / "TERMINOS.txt")
    copiar_arbol(RAIZ / "recursos" / "fuentes", rec / "fuentes")  # fuentes e iconos del panel
    shutil.copy2(RAIZ / ".env.example", DIST / ".env.example")
    # Código del ESP-32 (opcional), sin secretos.h: lleva el nombre y la clave de tu WiFi.
    shutil.copytree(RAIZ / "BotMinecraft", DIST / "BotMinecraft", dirs_exist_ok=True,
                    ignore=shutil.ignore_patterns("secretos.h"))
    (DIST / "LEEME.txt").write_text(LEEME, encoding="utf-8")


# ------------------------------------------------------------------ 3. Node portátil
def node():
    paso(f"Node.js {NODE_VERSION} portátil")
    base = f"https://nodejs.org/dist/{NODE_VERSION}"
    nombre = f"node-{NODE_VERSION}-win-x64.zip"
    zip_node = descargar(f"{base}/{nombre}", CACHE / nombre)
    sumas = urllib.request.urlopen(urllib.request.Request(f"{base}/SHASUMS256.txt", headers=AGENTE), timeout=60).read().decode()
    esperado = next(l.split()[0] for l in sumas.splitlines() if l.endswith(nombre))
    if sha256(zip_node) != esperado:
        zip_node.unlink()
        sys.exit("La descarga de Node no coincide con su suma SHA-256. Vuelve a intentarlo.")
    destino = DIST / "runtime" / "node"
    destino.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(zip_node) as z:
        miembro = next(n for n in z.namelist() if n.endswith("/node.exe"))
        (destino / "node.exe").write_bytes(z.read(miembro))
        licencia = next(n for n in z.namelist() if n.count("/") == 1 and n.endswith("/LICENSE"))
        (destino / "LICENSE").write_bytes(z.read(licencia))


# ------------------------------------------------------------------ 4. Python portátil
def python():
    paso(f"Python {PY_VERSION} portátil con las librerías de la voz, el orbe y TikTok")
    nombre = f"python-{PY_VERSION}-embed-amd64.zip"
    zip_py = descargar(f"https://www.python.org/ftp/python/{PY_VERSION}/{nombre}", CACHE / nombre)
    destino = DIST / "runtime" / "python"
    shutil.rmtree(destino, ignore_errors=True)
    with zipfile.ZipFile(zip_py) as z:
        z.extractall(destino)
    # El Python embebido no trae tkinter (lo necesita el orbe): se copia del Python instalado, que es la misma versión.
    base = Path(sys.base_prefix)
    for f in ("_tkinter.pyd", "tcl86t.dll", "tk86t.dll", "zlib1.dll"):  # Tcl 8.6 necesita zlib1.dll
        shutil.copy2(base / "DLLs" / f, destino / f)
    copiar_arbol(base / "Lib" / "tkinter", destino / "Lib" / "tkinter", ignorar=("__pycache__", "test"))
    copiar_arbol(base / "tcl", destino / "tcl", ignorar=("*.lib", "*.sh", "nmake"))
    pth = next(destino.glob("python*._pth"))
    pth.write_text(re.sub(r"#\s*import site", "import site", pth.read_text()) + "Lib\nLib\\site-packages\n")
    print("  instalando librerías (pip)…")
    # Mismas versiones que las de este PC (las probadas): se fijan con un archivo de restricciones.
    congeladas = subprocess.run([sys.executable, "-m", "pip", "freeze"], capture_output=True, text=True, check=True).stdout
    restricciones = CACHE / "restricciones.txt"
    restricciones.write_text("\n".join(l for l in congeladas.splitlines() if "==" in l and not l.startswith("-e")), encoding="utf-8")
    subprocess.run([sys.executable, "-m", "pip", "install", "--quiet", "--disable-pip-version-check", "--prefer-binary",
                    "--target", str(destino / "Lib" / "site-packages"), "-c", str(restricciones),
                    "-r", str(RAIZ / "sentidos-voz" / "requirements.txt")],
                   check=True)


# ------------------------------------------------------------------ 5. licencias de terceros
# Paquetes que no declaran la licencia en el paquete instalado (comprobado en su repositorio).
SIN_ARCHIVO = {"EulerApiSdk": "MIT (según su repositorio github.com/EulerStream/Euler-Api-Sdk)"}
NOMBRES_LICENCIA = ("LICENSE", "LICENCE", "COPYING", "LICENSE-MIT", "LICENSE.MIT")


def textos_de_licencia(carpeta):
    """Textos de los archivos LICENSE/COPYING de una carpeta de paquete."""
    textos = []
    for f in sorted(carpeta.iterdir()) if carpeta.is_dir() else []:
        if f.is_file() and f.name.upper().split(".")[0] in NOMBRES_LICENCIA or f.is_file() and f.name.upper().startswith("LICENSE"):
            try:
                textos.append(f.read_text(encoding="utf-8", errors="replace").strip())
            except OSError:
                pass
    return textos


def licencia_npm(datos):
    lic = datos.get("license") or datos.get("licenses") or "sin declarar"
    if isinstance(lic, dict):
        lic = lic.get("type", "sin declarar")
    if isinstance(lic, list):
        lic = " OR ".join(l.get("type", "?") if isinstance(l, dict) else str(l) for l in lic)
    return str(lic)


def licencias():
    """LICENCIAS_TERCEROS.txt: cada componente incluido con su licencia y el texto completo de cada licencia."""
    import json
    paso("Licencias de terceros")
    componentes = {}  # (nombre, versión) -> (licencia, [textos])

    # Node.js y Python
    componentes[("Node.js", NODE_VERSION)] = ("MIT y otras (ver texto)", textos_de_licencia(DIST / "runtime" / "node"))
    py_lic = DIST / "runtime" / "python" / "LICENSE.txt"
    componentes[("Python", PY_VERSION)] = ("PSF-2.0", [py_lic.read_text(encoding="utf-8", errors="replace").strip()] if py_lic.exists() else [])

    # Librerías de Python incluidas
    for info in sorted((DIST / "runtime" / "python" / "Lib" / "site-packages").glob("*.dist-info")):
        meta = (info / "METADATA").read_text(encoding="utf-8", errors="replace") if (info / "METADATA").exists() else ""
        campo = lambda clave: next((l.split(":", 1)[1].strip() for l in meta.splitlines() if l.startswith(clave + ":")), "")
        lic = campo("License-Expression") or campo("License") or ""
        if not lic or len(lic) > 80:  # algunos paquetes ponen el texto entero en "License"
            clasif = [l.split("::")[-1].strip() for l in meta.splitlines() if l.startswith("Classifier: License ::")]
            lic = ", ".join(clasif) or (lic[:80] + "…" if lic else "sin declarar")
        textos = textos_de_licencia(info / "licenses") + textos_de_licencia(info)
        nombre = campo("Name") or info.name
        lic = SIN_ARCHIVO.get(nombre, lic) if lic == "sin declarar" else lic
        componentes[(nombre, campo("Version"))] = (lic, textos)

    # Paquetes de Node (bot-minecraft): con pnpm aparecen repetidos; se cuentan una vez por nombre y versión.
    for pj in (DIST / "bot-minecraft" / "node_modules").rglob("package.json"):
        partes = pj.parent.parts
        if "node_modules" not in partes[-3:-1]:  # solo la raíz de cada paquete (node_modules/x o node_modules/@s/x)
            continue
        try:
            datos = json.loads(pj.read_text(encoding="utf-8", errors="replace"))
        except ValueError:
            continue
        if not datos.get("name") or not datos.get("version"):
            continue
        clave = (datos["name"], datos["version"])
        if clave not in componentes:
            componentes[clave] = (licencia_npm(datos), textos_de_licencia(pj.parent))

    # Agrupa los textos iguales para no repetirlos cientos de veces.
    grupos = {}
    for (nombre, version), (lic, textos) in sorted(componentes.items(), key=lambda kv: kv[0][0].lower()):
        for texto in textos or [""]:
            grupos.setdefault(texto, []).append(f"{nombre} {version}".strip())
    lineas = [
        f"LICENCIAS DE TERCEROS - Luna AI {VERSION_APP}",
        "=" * 60,
        "Luna AI es software libre bajo la licencia GPL-3.0 (archivo LICENSE).",
        "Incluye los siguientes componentes de terceros, cada uno con su propia licencia.",
        "Las fuentes del panel tienen sus licencias en recursos/fuentes/LICENCIAS.txt.",
        "El modelo de voz Whisper no va incluido: se descarga la primera vez que se usa el micrófono.",
        "",
        AVISO,
        "",
        f"RESUMEN ({len(componentes)} componentes)",
        "-" * 60,
    ]
    lineas += [f"  {n} {v}: {lic}" for (n, v), (lic, _t) in sorted(componentes.items(), key=lambda kv: kv[0][0].lower())]
    lineas += ["", "", "TEXTOS DE LAS LICENCIAS", "=" * 60]
    for texto, quienes in sorted(grupos.items(), key=lambda kv: (kv[0] == "", kv[1][0].lower())):
        lineas += ["", "-" * 60, "Usado por: " + ", ".join(quienes), "-" * 60]
        lineas.append(texto or "(El paquete no trae archivo de licencia; ver la licencia declarada en el resumen.)")
    (DIST / "LICENCIAS_TERCEROS.txt").write_text("\n".join(lineas) + "\n", encoding="utf-8")
    print(f"  {len(componentes)} componentes, {len(grupos)} textos distintos")


AVISO = ("Proyecto gratuito y no oficial: no tiene relación con Mojang, Microsoft ni TikTok. La voz (edge-tts) y la "
         "conexión con TikTok (TikTokLive) usan servicios que no son oficiales y pueden dejar de funcionar si cambian.")


# ------------------------------------------------------------------ 6. instalador
def nsis():
    paso("Instalador (NSIS)")
    candidatos = [Path(base) / "NSIS" / "makensis.exe" for base in (r"C:\Program Files (x86)", r"C:\Program Files")]
    makensis = next((str(c) for c in candidatos if c.exists()), None) or shutil.which("makensis")
    if not makensis:
        print(f"  No encuentro NSIS: la carpeta {DIST} ya funciona; instálalo (winget install NSIS.NSIS) para crear el Setup.exe.")
        return
    setup = TRABAJO / f"LunaAI-Setup-{VERSION_APP}.exe"
    tam_kb = sum(f.stat().st_size for f in DIST.rglob("*") if f.is_file()) // 1024
    script = TRABAJO / "LunaAI.nsi"
    # La página de términos de NSIS lee bien el texto en UTF-16 (con acentos y eñes).
    terminos = TRABAJO / "terminos_instalador.txt"
    terminos.write_text((RAIZ / "TERMINOS.txt").read_text(encoding="utf-8"), encoding="utf-16")
    datos = {"@VERSION@": VERSION_APP, "@DIST@": str(DIST), "@SALIDA@": str(setup), "@ICONO@": str(RAIZ / "recursos" / "luna.ico"),
             "@TAMKB@": str(tam_kb), "@TERMINOS@": str(terminos)}
    texto = NSI
    for clave, valor in datos.items():
        texto = texto.replace(clave, valor)
    script.write_text(texto, encoding="utf-8-sig")
    print("  comprimiendo (tarda unos minutos)…")
    subprocess.run([makensis, "/V2", "/INPUTCHARSET", "UTF8", str(script)], check=True)
    print(f"  Listo: {setup} ({setup.stat().st_size / 2**20:.0f} MB)")


LEEME = """LUNA AI - Asistente con IA para Minecraft Java
================================================

1. Abre «Luna AI» (acceso directo en el escritorio).
2. La primera vez te pedirá:
   - el nombre de tu asistente, si es chica o chico y su voz,
   - tu nick de Minecraft (a quién sigue y obedece),
   - una clave GRATIS de Groq: https://console.groq.com/keys
3. Abre tu mundo de Minecraft, pulsa Esc > Abrir en LAN, y luego «Iniciar» en el panel.

Hablarle: escribe su nombre en el chat del juego (o empieza con !), o mantén la tecla V para hablar por voz.
Servidores: pestaña «Dónde jugar». Los servidores públicos grandes prohíben bots: úsalo con amigos.
Versiones: Minecraft Java 1.13 o superior (probado hasta la 26.1).

Tus claves y la memoria de tu asistente se guardan solo en tu PC (carpeta de instalación).

Luna AI es gratis y de código abierto (GPL-3.0). Si quieres apoyar el proyecto, usa el botón «Apoyar» del panel:
es voluntario y no desbloquea nada.

Proyecto no oficial: no tiene relación con Mojang, Microsoft ni TikTok. La voz y la conexión con TikTok usan
servicios que no son oficiales y pueden dejar de funcionar si cambian.
Términos de uso: TERMINOS.txt. Licencias: LICENSE (Luna AI) y LICENCIAS_TERCEROS.txt (componentes incluidos).
"""

NSI = r"""
; Instalador de Luna AI (NSIS 3). Lo genera crear_instalador.py: no editar a mano.
Unicode true
SetCompressor /SOLID lzma
!include "MUI2.nsh"
!include "FileFunc.nsh"

!define APP "Luna AI"
!define VERSION "@VERSION@"
!define CLAVE_DESINSTALAR "Software\Microsoft\Windows\CurrentVersion\Uninstall\LunaAI"

Name "${APP}"
OutFile "@SALIDA@"
; Por usuario y sin pedir administrador (como antes con Inno).
InstallDir "$LOCALAPPDATA\Programs\Luna AI"
InstallDirRegKey HKCU "Software\LunaAI" "Carpeta"
RequestExecutionLevel user
ManifestDPIAware true
BrandingText "${APP} ${VERSION}"

VIProductVersion "@VERSION@.0"
VIAddVersionKey /LANG=1034 "ProductName" "${APP}"
VIAddVersionKey /LANG=1034 "FileDescription" "Instalador de ${APP}"
VIAddVersionKey /LANG=1034 "FileVersion" "${VERSION}"
VIAddVersionKey /LANG=1034 "ProductVersion" "${VERSION}"
VIAddVersionKey /LANG=1034 "CompanyName" "${APP}"
VIAddVersionKey /LANG=1034 "LegalCopyright" "${APP}"

!define MUI_ICON "@ICONO@"
!define MUI_UNICON "@ICONO@"
!define MUI_ABORTWARNING
!define MUI_FINISHPAGE_RUN "$INSTDIR\Luna AI.exe"
!define MUI_FINISHPAGE_RUN_TEXT "Abrir ${APP}"
; La casilla extra de la última página se usa para el acceso directo del escritorio.
!define MUI_FINISHPAGE_SHOWREADME ""
!define MUI_FINISHPAGE_SHOWREADME_TEXT "Crear un acceso directo en el escritorio"
!define MUI_FINISHPAGE_SHOWREADME_FUNCTION AccesoEscritorio

!insertmacro MUI_PAGE_WELCOME
; Términos y condiciones: hay que marcar "Acepto" para poder seguir.
!define MUI_LICENSEPAGE_CHECKBOX
!define MUI_LICENSEPAGE_TEXT_TOP "Desplázate para leerlos completos."
!define MUI_LICENSEPAGE_TEXT_BOTTOM "Para instalar ${APP} tienes que aceptarlos."
!define MUI_LICENSEPAGE_CHECKBOX_TEXT "Acepto los términos y condiciones"
!define MUI_PAGE_HEADER_TEXT "Términos y condiciones"
!define MUI_PAGE_HEADER_SUBTEXT "Léelos antes de instalar ${APP}."
!insertmacro MUI_PAGE_LICENSE "@TERMINOS@"
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "Spanish"

Function AccesoEscritorio
  CreateShortcut "$DESKTOP\${APP}.lnk" "$INSTDIR\Luna AI.exe"
FunctionEnd

Section "Luna AI" SecPrincipal
  SectionIn RO
  SetOutPath "$INSTDIR"
  SetOverwrite on
  File /r "@DIST@\*.*"
  WriteUninstaller "$INSTDIR\Desinstalar.exe"
  CreateShortcut "$SMPROGRAMS\${APP}.lnk" "$INSTDIR\Luna AI.exe"
  WriteRegStr HKCU "Software\LunaAI" "Carpeta" "$INSTDIR"
  ; Aparece en Configuración > Aplicaciones para desinstalarlo.
  WriteRegStr HKCU "${CLAVE_DESINSTALAR}" "DisplayName" "${APP}"
  WriteRegStr HKCU "${CLAVE_DESINSTALAR}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${CLAVE_DESINSTALAR}" "Publisher" "${APP}"
  WriteRegStr HKCU "${CLAVE_DESINSTALAR}" "DisplayIcon" "$INSTDIR\Luna AI.exe"
  WriteRegStr HKCU "${CLAVE_DESINSTALAR}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${CLAVE_DESINSTALAR}" "UninstallString" '"$INSTDIR\Desinstalar.exe"'
  WriteRegDWORD HKCU "${CLAVE_DESINSTALAR}" "NoModify" 1
  WriteRegDWORD HKCU "${CLAVE_DESINSTALAR}" "NoRepair" 1
  WriteRegDWORD HKCU "${CLAVE_DESINSTALAR}" "EstimatedSize" @TAMKB@
SectionEnd

Section "Uninstall"
  Delete "$DESKTOP\${APP}.lnk"
  Delete "$SMPROGRAMS\${APP}.lnk"
  DeleteRegKey HKCU "${CLAVE_DESINSTALAR}"
  DeleteRegKey HKCU "Software\LunaAI"
  ; Se borra también lo creado al usarlo (claves, memoria, sesión de Microsoft): no deja datos personales.
  ; Solo si la carpeta es de verdad la de Luna, para no borrar nada más si se eligió otra.
  IfFileExists "$INSTDIR\Luna AI.exe" 0 +2
    RMDir /r "$INSTDIR"
SectionEnd
"""


if __name__ == "__main__":
    if PY[:2] != (3, 13):
        sys.exit("Ejecútalo con Python 3.13:  py -3.13 crear_instalador.py")
    shutil.rmtree(DIST, ignore_errors=True)
    DIST.mkdir(parents=True, exist_ok=True)
    panel()
    archivos()
    node()
    python()
    licencias()
    nsis()
    tam = sum(f.stat().st_size for f in DIST.rglob("*") if f.is_file())
    print(f"\nCarpeta lista: {DIST} ({tam / 2**20:.0f} MB sin comprimir)")
