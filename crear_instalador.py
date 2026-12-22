r"""Crea el instalador para compartir (%LOCALAPPDATA%\LunaAI-build\LunaAI-Setup-x.y.z.exe).

Junta en %LOCALAPPDATA%\LunaAI-build\LunaAI todo lo necesario para que funcione en otro PC sin instalar nada:
  - el panel (Luna AI.exe), bot.js con sus librerías, la voz, el orbe y TikTok,
  - Node.js y Python portátiles (runtime/), con las librerías de Python ya instaladas.
NO incluye tus datos: .env (claves), memoria, sesión de Microsoft ni tu skin.

Uso:  py -3.13 crear_instalador.py        (necesita Inno Setup 6 o 7 para el Setup.exe final)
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
VERSION_APP = "1.0.0"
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
    for f in ("sentidos.py", "voice_orb.py", "orbe.html", "tiktok_luna.py", "probar_voz.py", "requirements.txt"):
        shutil.copy2(RAIZ / "sentidos-voz" / f, voz / f)

    rec = DIST / "recursos"
    rec.mkdir(exist_ok=True)
    for f in ("luna.ico", "luna.png"):  # la skin personal (skin_luna.png) no se reparte
        shutil.copy2(RAIZ / "recursos" / f, rec / f)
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


# ------------------------------------------------------------------ 5. instalador
def inno():
    paso("Instalador (Inno Setup)")
    candidatos = [base / f"Inno Setup {v}" / "ISCC.exe" for v in (7, 6)
                  for base in (Path(os.environ.get("LOCALAPPDATA", "")) / "Programs", Path(r"C:\Program Files"),
                               Path(r"C:\Program Files (x86)"))]
    iscc = next((c for c in candidatos if c.exists()), None) or shutil.which("iscc")
    if not iscc:
        print(f"  No encuentro Inno Setup (6 o 7): la carpeta {DIST} ya funciona; instálalo para crear el Setup.exe.")
        return
    iss = TRABAJO / "LunaAI.iss"
    iss.write_text(ISS.format(version=VERSION_APP, dist=DIST, salida=TRABAJO, icono=RAIZ / "recursos" / "luna.ico"),
                   encoding="utf-8-sig")
    subprocess.run([str(iscc), "/Q", str(iss)], check=True)
    setup = TRABAJO / f"LunaAI-Setup-{VERSION_APP}.exe"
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
"""

ISS = r"""
[Setup]
AppName=Luna AI
AppVersion={version}
AppPublisher=Luna AI
DefaultDirName={{localappdata}}\Programs\Luna AI
DefaultGroupName=Luna AI
PrivilegesRequired=lowest
OutputDir={salida}
OutputBaseFilename=LunaAI-Setup-{version}
SetupIconFile={icono}
UninstallDisplayIcon={{app}}\Luna AI.exe
Compression=lzma2/ultra64
SolidCompression=yes
WizardStyle=modern
DisableProgramGroupPage=yes
ArchitecturesInstallIn64BitMode=x64compatible
ArchitecturesAllowed=x64compatible

[Languages]
Name: "es"; MessagesFile: "compiler:Languages\Spanish.isl"

[Tasks]
Name: "escritorio"; Description: "Crear un acceso directo en el escritorio"; GroupDescription: "Accesos directos:"

[Files]
Source: "{dist}\*"; DestDir: "{{app}}"; Flags: recursesubdirs createallsubdirs ignoreversion

[Icons]
Name: "{{group}}\Luna AI"; Filename: "{{app}}\Luna AI.exe"
Name: "{{autodesktop}}\Luna AI"; Filename: "{{app}}\Luna AI.exe"; Tasks: escritorio

[Run]
Filename: "{{app}}\Luna AI.exe"; Description: "Abrir Luna AI"; Flags: nowait postinstall skipifsilent

[UninstallDelete]
; Al desinstalar se borra también lo creado al usarlo (claves, memoria, sesión de Microsoft): no deja datos personales.
Type: filesandordirs; Name: "{{app}}"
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
    inno()
    tam = sum(f.stat().st_size for f in DIST.rglob("*") if f.is_file())
    print(f"\nCarpeta lista: {DIST} ({tam / 2**20:.0f} MB sin comprimir)")
