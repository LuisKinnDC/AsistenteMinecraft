"""Skin de Luna: obtenerla (PNG, URL o jugador premium) y aplicarla con un paquete de recursos.

Luna entra en LAN sin cuenta, así que el juego le pone una de sus 18 skins por defecto según su
nombre. El paquete sustituye esas skins por defecto por la de Luna: la ve tu cliente (y tu directo).
Tu skin no cambia, porque tu cuenta tiene la suya propia.
"""

import base64
import hashlib
import io
import json
import os
import re
import urllib.request
from pathlib import Path

import psutil
from PIL import Image

try:
    import truststore  # valida certificados con el almacén de Windows, como el navegador

    truststore.inject_into_ssl()
except ImportError:
    pass

NOMBRE_PACK = "LunaAI_Skin"
FORMATO_PACK = 84  # Minecraft 26.1 (resource_major del version.json del juego)
SKINS_DEFECTO = ["alex", "ari", "efe", "kai", "makena", "noor", "steve", "sunny", "zuri"]
AGENTE = {"User-Agent": "LunaAI-Panel/1.0"}


def carpeta_minecraft():
    return Path(os.environ.get("APPDATA", Path.home())) / ".minecraft"


# --------------------------------------------------------------- modelo
def modelo_por_nombre(nombre):
    """Qué skin por defecto (y qué brazos) le pone el juego a un jugador sin cuenta con ese nombre."""
    h = bytearray(hashlib.md5(f"OfflinePlayer:{nombre}".encode()).digest())
    h[6] = (h[6] & 0x0F) | 0x30  # UUID versión 3, como UUID.nameUUIDFromBytes de Java
    h[8] = (h[8] & 0x3F) | 0x80
    msb = int.from_bytes(h[:8], "big", signed=True)
    lsb = int.from_bytes(h[8:], "big", signed=True)
    hilo = (msb ^ lsb) & 0xFFFFFFFFFFFFFFFF
    alto, bajo = (hilo >> 32) & 0xFFFFFFFF, hilo & 0xFFFFFFFF
    codigo = alto ^ bajo
    if codigo >= 2 ** 31:
        codigo -= 2 ** 32
    indice = codigo % 18  # Python ya da el resto positivo, como Math.floorMod
    return ("slim" if indice < 9 else "wide"), SKINS_DEFECTO[indice % 9]


def skin_es_fina(img):
    """Las skins de brazos finos dejan transparente la última columna del brazo."""
    return img.getpixel((54, 20))[3] == 0 and img.getpixel((55, 31))[3] == 0


# ------------------------------------------------------------- obtener
def descargar(url):
    with urllib.request.urlopen(urllib.request.Request(url, headers=AGENTE), timeout=15) as r:
        return r.read(), r.headers.get_content_type()


def skin_de_jugador(nombre):
    """Skin de un jugador premium a través de la API oficial de Mojang."""
    datos, _ = descargar(f"https://api.mojang.com/users/profiles/minecraft/{nombre}")
    uid = json.loads(datos)["id"]
    perfil, _ = descargar(f"https://sessionserver.mojang.com/session/minecraft/profile/{uid}")
    for prop in json.loads(perfil).get("properties", []):
        if prop.get("name") == "textures":
            texturas = json.loads(base64.b64decode(prop["value"]))
            return descargar(texturas["textures"]["SKIN"]["url"])[0]
    raise ValueError(f"{nombre} no tiene skin propia")


def obtener_skin(origen):
    """Devuelve la skin como imagen RGBA de 64x64 desde un archivo, una URL o un nombre de jugador."""
    origen = origen.strip().strip('"')
    if not origen:
        raise ValueError("Escribe una URL, elige un PNG o pon el nombre de un jugador.")
    if Path(origen).is_file():
        datos = Path(origen).read_bytes()
    elif re.match(r"^https?://", origen, re.I):
        # NameMC: la página de una skin -> su textura
        m = re.match(r"^https?://(?:www\.)?namemc\.com/skin/([0-9a-f]+)", origen, re.I)
        datos, tipo = descargar(f"https://s.namemc.com/i/{m.group(1)}.png" if m else origen)
        if not datos.startswith(b"\x89PNG"):
            raise ValueError(f"Ese enlace no es una imagen PNG ({tipo}). Usa el enlace directo a la descarga del PNG.")
    elif re.match(r"^[A-Za-z0-9_]{3,16}$", origen):
        datos = skin_de_jugador(origen)
    else:
        raise ValueError("No encuentro ese archivo, y no parece una URL ni un nombre de jugador.")
    return normalizar(Image.open(io.BytesIO(datos)))


def normalizar(img):
    img = img.convert("RGBA")
    ancho, alto = img.size
    if ancho == alto and ancho % 64 == 0 and ancho > 64:
        img = img.resize((64, 64), Image.NEAREST)  # skins HD: se reducen
    elif (ancho, alto) == (64, 32):
        img = convertir_antigua(img)
    elif (ancho, alto) != (64, 64):
        raise ValueError(f"Una skin mide 64x64 (o 64x32 la antigua); esta mide {ancho}x{alto}.")
    return img


def convertir_antigua(img):
    """Formato anterior a 1.8 (64x32): la pierna y el brazo izquierdos son el espejo de los derechos."""
    nueva = Image.new("RGBA", (64, 64), (0, 0, 0, 0))
    nueva.paste(img, (0, 0))
    for (x, y), destino in (((0, 16), (16, 48)), ((40, 16), (32, 48))):
        trozo = img.crop((x, y, x + 16, y + 16))
        caras = [trozo.crop((4 * i, 4, 4 * i + 4, 16)).transpose(Image.FLIP_LEFT_RIGHT) for i in range(4)]
        tapas = [trozo.crop((4 + 4 * i, 0, 8 + 4 * i, 4)).transpose(Image.FLIP_LEFT_RIGHT) for i in range(2)]
        dx, dy = destino
        orden = [2, 1, 0, 3]  # al reflejar, exterior e interior se intercambian
        for i, cara in enumerate(caras):
            nueva.paste(caras[orden[i]], (dx + 4 * i, dy + 4))
        nueva.paste(tapas[0], (dx + 4, dy))
        nueva.paste(tapas[1], (dx + 8, dy))
    return nueva


# --------------------------------------------------------------- vista previa
def vista_frontal(img, fino, escala=7):
    """Dibuja a Luna de frente (con las capas exteriores) para la vista previa."""
    b = 3 if fino else 4
    lienzo = Image.new("RGBA", (8 + 2 * b, 32), (0, 0, 0, 0))

    def pegar(caja, capa, destino):
        lienzo.alpha_composite(img.crop(caja), destino)
        lienzo.alpha_composite(img.crop(capa), destino)

    pegar((8, 8, 16, 16), (40, 8, 48, 16), (b, 0))  # cabeza
    pegar((20, 20, 28, 32), (20, 36, 28, 48), (b, 8))  # cuerpo
    pegar((44, 20, 44 + b, 32), (44, 36, 44 + b, 48), (0, 8))  # brazo derecho
    pegar((36, 52, 36 + b, 64), (52, 52, 52 + b, 64), (b + 8, 8))  # brazo izquierdo
    pegar((4, 20, 8, 32), (4, 36, 8, 48), (b, 20))  # pierna derecha
    pegar((20, 52, 24, 64), (4, 52, 8, 64), (b + 4, 20))  # pierna izquierda
    return lienzo.resize((lienzo.width * escala, lienzo.height * escala), Image.NEAREST)


# ------------------------------------------------------------ aplicar
def minecraft_abierto():
    for p in psutil.process_iter(["name", "cmdline"]):
        try:
            if (p.info["name"] or "").lower() in ("javaw.exe", "java.exe") and "minecraft" in " ".join(p.info["cmdline"] or []).lower():
                return True
        except psutil.Error:
            continue
    return False


def aplicar_skin(img, icono=None):
    """Crea el paquete de recursos con la skin. Devuelve (ruta del paquete, ¿se activó solo?)."""
    mc = carpeta_minecraft()
    if not mc.exists():
        raise ValueError(f"No encuentro la carpeta de Minecraft en {mc}.")
    pack = mc / "resourcepacks" / NOMBRE_PACK
    texturas = pack / "assets" / "minecraft" / "textures" / "entity" / "player"
    for modelo in ("slim", "wide"):
        (texturas / modelo).mkdir(parents=True, exist_ok=True)
        for nombre in SKINS_DEFECTO:
            img.save(texturas / modelo / f"{nombre}.png")
    meta = {"pack": {"description": "Skin de Luna AI", "min_format": FORMATO_PACK, "max_format": FORMATO_PACK}}
    (pack / "pack.mcmeta").write_text(json.dumps(meta, indent=2), encoding="utf-8")
    if icono and Path(icono).exists():
        Image.open(icono).convert("RGBA").resize((128, 128), Image.LANCZOS).save(pack / "pack.png")

    # Activarlo solo es seguro con el juego cerrado: al salir, Minecraft reescribe options.txt.
    activado = False
    opciones = mc / "options.txt"
    if not minecraft_abierto() and opciones.exists():
        texto = opciones.read_text(encoding="utf-8")
        m = re.search(r"^resourcePacks:(\[.*\])$", texto, re.M)
        packs = json.loads(m.group(1)) if m else []
        entrada = f"file/{NOMBRE_PACK}"
        if entrada not in packs:
            packs = (packs or ["vanilla"]) + [entrada]
            nueva = "resourcePacks:" + json.dumps(packs, separators=(",", ":"))
            texto = re.sub(r"^resourcePacks:.*$", nueva, texto, flags=re.M) if m else texto + "\n" + nueva + "\n"
            opciones.write_text(texto, encoding="utf-8")
        activado = True
    return pack, activado


def pack_activo():
    opciones = carpeta_minecraft() / "options.txt"
    if not opciones.exists():
        return False
    return f"file/{NOMBRE_PACK}" in opciones.read_text(encoding="utf-8", errors="replace")
