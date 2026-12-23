"""Luna AI - Orbe de voz: una luna con anillo de polvo estelar, con los subtítulos debajo, encima de Minecraft.

  Click izquierdo + arrastrar : mover (recuerda la posición)
  Click derecho               : menú (subtítulos, tamaño, fondo, cerrar)

Para el directo, captura esta ventana ("Luna Orbe") con "Captura de ventana" en TikTok LIVE Studio u OBS.
Por defecto el fondo es transparente en tu pantalla; en la captura sale negro (quítalo con el filtro "Color key"
o déjalo como tarjeta oscura). También hay fondo "oscuro" y "verde" (chroma key): clic derecho > Fondo, o la pestaña
Orbe del panel. Con el fondo transparente, para arrastrarlo pincha sobre la luna, el anillo o los subtítulos.
El orbe nunca toma el foco: Minecraft lo conserva aunque el orbe aparezca o lo arrastres.

Minecraft debe estar en modo ventana o pantalla completa sin bordes.

Diseño y código propios de Luna AI (no usa librerías de orbes ni código de terceros).
"""

import asyncio
import ctypes
import json
import math
import os
import queue
import threading
import time
import tkinter as tk
from ctypes import wintypes
from pathlib import Path

import numpy as np
import websockets
from PIL import Image, ImageDraw, ImageFont, ImageTk

NOMBRE = os.environ.get("ASISTENTE_NOMBRE", "").strip() or "Luna"

URI_BOT = os.environ.get("LUNA_WS", "ws://localhost:8080")
ARCHIVO_CONFIG = Path(os.environ.get("LUNA_ORB_CONFIG", Path(__file__).resolve().parent / "orb_config.json"))

TAMANOS = {"Pequeño": 140, "Mediano": 200, "Grande": 280}  # lado de la esfera (a escala 100 %)
FONDOS = {"oscuro": (12, 14, 21), "verde": (0, 255, 0), "transparente": None}
# Transparente = "color clave": Windows no dibuja los píxeles de este color (en tu pantalla se ve lo de detrás), pero
# la ventana se pinta de forma normal, así que los programas de directo SÍ la capturan (ese color sale casi negro).
# La transparencia por píxel (UpdateLayeredWindow) se ve más suave, pero "Captura de ventana" la ve vacía.
CLAVE = (1, 2, 3)
BORDE_PUNTOS = (12, 14, 21)  # los bordes suaves de los puntos se mezclan con este tono oscuro
UMBRAL_CLAVE = 0.06          # por debajo de esta opacidad, el píxel es transparente
ANCHO_TEXTO = 1.7   # ancho de la ventana respecto a la esfera (para que quepan los subtítulos)
ALTO_TEXTO = 0.5    # alto de la zona de subtítulos respecto a la esfera
FPS = 30  # hablando, escuchando o en alerta
FPS_REPOSO = 20  # en calma gasta menos CPU (la animación es lenta y no se nota)
OCULTAR_TEXTO_S = 6.0

# Colores del orbe: plata lunar, lavanda y cian (los del panel) y rojo para la alerta.
LUNA_CLARA, LUNA_OSCURA = (236, 232, 255), (92, 84, 140)
LAVANDA, CIAN, ROJO = (199, 191, 255), (123, 208, 255), (251, 113, 133)
DOS_PI = math.pi * 2

# Por estado: giro del anillo, radio del anillo, ondulación del anillo, brillo del halo, fases de la luna,
# ondas de voz, temblor, tinte rojo, tinte cian y brillo general.
NOMBRES = ("giro", "radio_anillo", "ondula", "halo", "fases", "ondas", "temblor", "rojo", "cian", "brillo")
PARAMETROS = {
    "NORMAL": (0.35, 0.40, 0.0, 0.40, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0),
    "ESCUCHANDO": (1.0, 0.35, 1.0, 0.70, 0.0, 0.0, 0.0, 0.0, 1.0, 1.0),
    "HABLANDO": (0.6, 0.41, 0.3, 0.60, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0),
    "ALERTA": (1.6, 0.40, 0.4, 0.60, 0.0, 0.0, 1.0, 1.0, 0.0, 1.0),
    "DESCONECTADO": (0.15, 0.40, 0.0, 0.20, 1.0, 0.0, 0.0, 0.0, 0.0, 0.55),
}
VELOCIDAD_CAMBIO = 6  # rapidez con que se mezcla un estado con el siguiente
RADIO_LUNA = 0.20     # en fracción del lado del orbe
INCLINACION = -0.38   # el anillo se ve inclinado, como el de Saturno
APLASTADO = 0.30      # y en perspectiva (elipse)
POLVO = 170           # granos de polvo estelar en el anillo


def acercar(actual, meta, ritmo, dt):
    return actual + (meta - actual) * (1 - math.exp(-ritmo * dt))


def onda(x):
    return 0.5 - 0.5 * math.cos(x)


def suave(x):
    """Curva en S entre 0 y 1."""
    x = np.clip(x, 0, 1)
    return x * x * (3 - 2 * x)


class OrbeLuna:
    """La luna de Luna: esfera con cráteres iluminada de lado, halo, anillo de polvo estelar en órbita y ondas al hablar.

    Devuelve cada cuadro como luz (RGB premultiplicada) y opacidad.
    """

    def __init__(self):
        azar = np.random.default_rng(7)  # siempre el mismo dibujo
        self.polvo_angulo = azar.uniform(0, DOS_PI, POLVO).astype(np.float32)
        self.polvo_radio = azar.normal(1, 0.06, POLVO).astype(np.float32)
        self.polvo_tamano = azar.uniform(0.7, 1.6, POLVO).astype(np.float32)
        self.polvo_brillo = azar.uniform(0.45, 1.0, POLVO).astype(np.float32)
        self.polvo_fase = azar.uniform(0, DOS_PI, POLVO).astype(np.float32)
        # Cráteres: (x, y, radio, profundidad) en coordenadas del disco (-1..1).
        self.crateres = [(-0.35, -0.25, 0.28, 0.35), (0.30, 0.10, 0.22, 0.30), (0.05, 0.48, 0.18, 0.28), (-0.15, 0.20, 0.12, 0.25),
                         (0.45, -0.40, 0.14, 0.22), (-0.55, 0.35, 0.10, 0.2), (0.15, -0.55, 0.09, 0.2), (0.60, 0.40, 0.08, 0.18)]
        self.tabla = {e: np.array(v, dtype=np.float64) for e, v in PARAMETROS.items()}
        self.pesos = {e: float(e == "DESCONECTADO") for e in PARAMETROS}
        self.reloj = self.giro = self.fase_luna = self.nivel = 0.0
        self.ondas = []  # radios (en fracción del lado) de las ondas de voz que se expanden
        self.proxima_onda = 0.0
        self.color_halo = LAVANDA

    def redimensionar(self, lado, escala):
        self.lado, self.escala = lado, escala
        c = (lado - 1) / 2
        y, x = np.mgrid[0:lado, 0:lado].astype(np.float32)
        self.u, self.v = (x - c) / lado, (y - c) / lado
        self.dist = np.hypot(self.u, self.v)
        self.px = 1 / lado
        # Esfera: normal de cada píxel del disco y textura de cráteres (fija, calculada una vez).
        nx, ny = self.u / RADIO_LUNA, self.v / RADIO_LUNA
        r2 = nx * nx + ny * ny
        self.nx, self.ny, self.nz = nx, ny, np.sqrt(np.clip(1 - r2, 0, 1))
        textura = np.ones_like(nx)
        for cx, cy, cr, hondo in self.crateres:
            d = np.hypot(nx - cx, ny - cy) / cr
            textura -= hondo * np.exp(-(d ** 4)) * (1 - 0.6 * np.clip(d, 0, 1))   # hueco
            textura += 0.12 * hondo * np.exp(-((d - 1.05) / 0.18) ** 2)            # borde iluminado
        manchas = 0.18 * np.exp(-(((nx + 0.2) / 0.55) ** 2 + ((ny - 0.05) / 0.4) ** 2))  # "mares" oscuros
        self.textura = np.clip(textura - manchas, 0.35, 1.15)
        self.disco = np.clip((RADIO_LUNA - self.dist) / self.px + 0.5, 0, 1)  # borde suavizado
        self.halo_base = np.exp(-np.maximum(self.dist - RADIO_LUNA, 0) / 0.055) * (1 - self.disco)
        k = max(2, math.ceil(2 * escala) + 1)
        oy, ox = np.mgrid[-k:k + 1, -k:k + 1]
        self.desp_x, self.desp_y = ox.ravel(), oy.ravel()
        # Casi invisible, pero con opacidad dentro del orbe: así se puede agarrar (con fondo opaco).
        self.agarre = np.where(self.dist < 0.42, 2 / 255, 0).astype(np.float32)

    @staticmethod
    def energia(estado, t):
        """Nivel de "voz" simulado: el orbe no oye el audio, así que imita el ritmo de quien habla o escucha."""
        if estado == "ESCUCHANDO":
            return 0.4 + 0.32 * onda(t * 17) + 0.18 * onda(t * 8.2 + 3)
        if estado == "HABLANDO":
            return 0.3 + 0.35 * onda(t * 12.4) + 0.2 * onda(t * 6 + 1.2)
        return 0.0

    def _polvo(self, p, t, radio_anillo, ondula, luz, opacidad, lado):
        """Granos del anillo: los de detrás de la luna se tapan; los de delante, no."""
        angulo = self.polvo_angulo + self.giro
        r = radio_anillo * self.polvo_radio
        if ondula > 0.01:
            r = r * (1 + 0.07 * ondula * (0.3 + self.nivel) * np.sin(3 * angulo - t * 5 + self.polvo_fase))
        ex, ey = np.cos(angulo) * r, np.sin(angulo) * r * APLASTADO
        ci, si = math.cos(INCLINACION), math.sin(INCLINACION)
        x, y = ex * ci - ey * si, ex * si + ey * ci
        delante = np.sin(angulo) > 0
        tapado = (~delante) & (np.hypot(x, y) < RADIO_LUNA * 0.98)
        brillo = self.polvo_brillo * (0.55 + 0.45 * delante) * (0.75 + 0.25 * np.sin(t * 3 + self.polvo_fase))
        brillo = np.where(tapado, 0, brillo) * p["brillo"]
        cx, cy = (x + 0.5) * lado - 0.5, (y + 0.5) * lado - 0.5
        radio_punto = self.polvo_tamano * self.escala * (0.8 + 0.4 * delante)
        celda_x = np.floor(cx).astype(np.int32)[:, None] + self.desp_x
        celda_y = np.floor(cy).astype(np.int32)[:, None] + self.desp_y
        distancia = np.hypot(celda_x + 0.5 - cx[:, None], celda_y + 0.5 - cy[:, None])
        cobertura = np.clip(radio_punto[:, None] - distancia + 0.5, 0, 1) * brillo[:, None]
        dentro = (celda_x >= 0) & (celda_x < lado) & (celda_y >= 0) & (celda_y < lado) & (cobertura > 0)
        indice = (celda_y * lado + celda_x)[dentro]
        peso = cobertura[dentro]
        de_quien = np.nonzero(dentro)[0]
        # Color de cada grano: del cian al lavanda según su posición en la órbita (o al rojo en alerta).
        mezcla = (0.5 + 0.5 * np.sin(angulo + self.polvo_fase))[de_quien, None]
        base = np.array(CIAN, np.float32) / 255 * (1 - mezcla) + np.array(LAVANDA, np.float32) / 255 * mezcla
        base = base * (1 - p["rojo"]) + np.array(ROJO, np.float32) / 255 * p["rojo"]
        total = lado * lado
        opacidad += np.bincount(indice, weights=peso, minlength=total).reshape(lado, lado)
        for c in range(3):
            luz[..., c] += np.bincount(indice, weights=peso * base[:, c], minlength=total).reshape(lado, lado)

    def dibujar(self, estado, dt):
        for e in self.pesos:
            self.pesos[e] = acercar(self.pesos[e], float(e == estado), VELOCIDAD_CAMBIO, dt)
        total = sum(self.pesos.values())
        for e in self.pesos:
            self.pesos[e] /= total
        p = dict(zip(NOMBRES, sum(self.pesos[e] * self.tabla[e] for e in self.pesos).tolist()))
        meta = sum(w * self.energia(e, self.reloj) for e, w in self.pesos.items())
        self.nivel = acercar(self.nivel, meta, 14 if meta > self.nivel else 4, dt)
        self.reloj += dt
        t, lado, nivel = self.reloj, self.lado, self.nivel
        self.giro += dt * p["giro"] * (1 + 0.8 * nivel)
        self.fase_luna += dt * 0.9 * p["fases"]

        # Color del halo: lavanda; cian al escuchar; rojo en alerta.
        color = np.array(LAVANDA, np.float32)
        color = color * (1 - p["cian"]) + np.array(CIAN, np.float32) * p["cian"]
        color = color * (1 - p["rojo"]) + np.array(ROJO, np.float32) * p["rojo"]
        self.color_halo = tuple(int(c) for c in color)
        color = color / 255

        # La luna: luz de lado (fija) o recorriendo sus fases mientras conecta. De noche se ve la cara oscura un poco.
        angulo_luz = 0.75 + self.fase_luna
        lx, ly, lz = math.sin(angulo_luz), -0.3, math.cos(angulo_luz)
        norma = math.sqrt(lx * lx + ly * ly + lz * lz)
        iluminada = suave((self.nx * lx + self.ny * ly + self.nz * lz) / norma * 2.5 + 0.35)
        brillo_luna = p["brillo"] * (0.92 + 0.25 * nivel * p["ondas"])
        clara = np.array(LUNA_CLARA, np.float32) / 255
        oscura = np.array(LUNA_OSCURA, np.float32) / 255
        tono = (iluminada * 0.88 + 0.12)[..., None] * self.textura[..., None]
        luna = (oscura * 0.35 + (clara - oscura * 0.35) * tono) * brillo_luna
        luna = luna * (1 - 0.35 * p["rojo"]) + np.array(ROJO, np.float32) / 255 * (0.35 * p["rojo"]) * tono
        borde_luz = np.exp(-((1 - self.nz) / 0.08)) * 0.25  # filo luminoso
        luna = np.clip(luna + borde_luz[..., None] * color, 0, 1)

        luz = luna * self.disco[..., None]
        opacidad = self.disco.copy()
        halo = self.halo_base * p["halo"] * (0.8 + 0.6 * nivel)
        luz += color * halo[..., None]
        opacidad += halo

        # Ondas de voz: al hablar, la luna suelta anillos que se expanden y se desvanecen.
        if p["ondas"] > 0.3 and nivel > 0.45 and t >= self.proxima_onda:
            self.ondas.append(RADIO_LUNA * 1.05)
            self.proxima_onda = t + 0.32
        vivas = []
        for r in self.ondas:
            r += dt * 0.16
            if r < 0.49:
                vivas.append(r)
                fuerza = (1 - (r - RADIO_LUNA) / (0.49 - RADIO_LUNA)) * 0.55 * p["brillo"]
                anillo = np.exp(-((self.dist - r) / (1.6 * self.px)) ** 2) * fuerza * (1 - self.disco)
                luz += color * anillo[..., None]
                opacidad += anillo
        self.ondas = vivas

        radio_anillo = RADIO_LUNA * 1.95 * (p["radio_anillo"] / 0.40)
        self._polvo(p, t, radio_anillo, p["ondula"], luz, opacidad, lado)

        opacidad = np.clip(opacidad, 0, 1).astype(np.float32)
        luz = np.minimum(np.clip(luz, 0, 1), opacidad[..., None]).astype(np.float32)
        if p["temblor"] > 0.05:  # alerta: tiembla
            dx = int(round(p["temblor"] * 2 * self.escala * math.sin(t * 37)))
            dy = int(round(p["temblor"] * 2 * self.escala * math.cos(t * 29)))
            luz, opacidad = np.roll(luz, (dy, dx), axis=(0, 1)), np.roll(opacidad, (dy, dx), axis=(0, 1))
        return luz, opacidad

    def color_medio(self):
        return self.color_halo


class Subtitulos:
    """Texto debajo de la esfera, letra a letra, en un recuadro oscuro (como subtítulos de directo)."""

    def __init__(self):
        self.clave = None
        self.capa = None

    def preparar(self, ancho, alto, escala):
        self.ancho, self.alto = ancho, alto
        self.margen = round(8 * escala)
        # Que quepan siempre 3 líneas: se prueba la letra más grande que entra.
        for tamano in range(max(12, round(alto * 0.25)), 9, -1):
            try:
                self.fuente = ImageFont.truetype("seguisb.ttf", tamano)  # Segoe UI Semibold
            except OSError:
                self.fuente = ImageFont.load_default()
                break
            if 3 * self._alto_linea() + 2 * self.margen <= alto:
                break
        self.clave = None

    def _alto_linea(self):
        return self.fuente.getbbox("Áy")[3] + round(self.margen * 0.3)

    def _lineas(self, texto):
        """Reparte el texto completo en líneas: así no salta de sitio mientras se escribe."""
        medir = ImageDraw.Draw(Image.new("L", (1, 1)))
        maximo = self.ancho - 4 * self.margen
        lineas, actual = [], ""
        for palabra in texto.split():
            prueba = f"{actual} {palabra}".strip()
            if medir.textlength(prueba, font=self.fuente) <= maximo or not actual:
                actual = prueba
            else:
                lineas.append(actual)
                actual = palabra
        if actual:
            lineas.append(actual)
        return lineas

    def capa_para(self, texto, letras, borde):
        """RGBA (luz premultiplicada y opacidad) de la zona de subtítulos; None si no hay nada que mostrar."""
        if not texto:
            return None
        clave = (texto, letras, borde)
        if clave == self.clave:
            return self.capa
        lineas, mostradas, cuenta = self._lineas(texto), [], 0
        for linea in lineas:
            if cuenta >= letras:
                break
            mostradas.append(linea[:max(0, letras - cuenta)])
            cuenta += len(linea) + 1
        mostradas = mostradas[-3:]  # como subtítulos: se ven las 3 últimas líneas
        imagen = Image.new("RGBA", (self.ancho, self.alto), (0, 0, 0, 0))
        dibujo = ImageDraw.Draw(imagen)
        alto_linea = self._alto_linea()
        alto_caja = alto_linea * max(1, len(lineas[:3])) + 2 * self.margen
        y0 = max(0, (self.alto - alto_caja) // 2)
        dibujo.rounded_rectangle((self.margen, y0, self.ancho - self.margen - 1, y0 + alto_caja), radius=self.margen * 1.4,
                                 fill=(12, 10, 24, 215), outline=borde + (255,), width=max(2, self.margen // 5))
        for i, linea in enumerate(mostradas):
            ancho_linea = dibujo.textlength(linea, font=self.fuente)
            dibujo.text(((self.ancho - ancho_linea) / 2, y0 + self.margen + i * alto_linea), linea, font=self.fuente,
                        fill=(245, 242, 255, 255))
        rgba = np.asarray(imagen, dtype=np.float32) / 255
        opacidad = rgba[..., 3]
        self.capa = (rgba[..., :3] * opacidad[..., None], opacidad)
        self.clave = clave
        return self.capa


# ------------------------------------------------- Ventana (Win32: estilos y transparencia)
class BLENDFUNCTION(ctypes.Structure):
    _fields_ = [("op", ctypes.c_byte), ("flags", ctypes.c_byte), ("alfa", ctypes.c_ubyte), ("formato", ctypes.c_byte)]


class BITMAPINFOHEADER(ctypes.Structure):
    _fields_ = [
        ("biSize", wintypes.DWORD), ("biWidth", wintypes.LONG), ("biHeight", wintypes.LONG),
        ("biPlanes", wintypes.WORD), ("biBitCount", wintypes.WORD), ("biCompression", wintypes.DWORD),
        ("biSizeImage", wintypes.DWORD), ("biXPelsPerMeter", wintypes.LONG), ("biYPelsPerMeter", wintypes.LONG),
        ("biClrUsed", wintypes.DWORD), ("biClrImportant", wintypes.DWORD),
    ]


user32 = ctypes.WinDLL("user32", use_last_error=True)
gdi32 = ctypes.WinDLL("gdi32", use_last_error=True)
user32.GetAncestor.argtypes = [wintypes.HWND, wintypes.UINT]
user32.GetAncestor.restype = wintypes.HWND
user32.GetWindowLongW.argtypes = [wintypes.HWND, ctypes.c_int]
user32.GetWindowLongW.restype = ctypes.c_long
user32.SetWindowLongW.argtypes = [wintypes.HWND, ctypes.c_int, ctypes.c_long]
user32.UpdateLayeredWindow.argtypes = [
    wintypes.HWND, wintypes.HDC, ctypes.POINTER(wintypes.POINT), ctypes.POINTER(wintypes.SIZE), wintypes.HDC,
    ctypes.POINTER(wintypes.POINT), wintypes.COLORREF, ctypes.POINTER(BLENDFUNCTION), wintypes.DWORD,
]
user32.UpdateLayeredWindow.restype = wintypes.BOOL
gdi32.CreateCompatibleDC.argtypes = [wintypes.HDC]
gdi32.CreateCompatibleDC.restype = wintypes.HDC
gdi32.CreateDIBSection.argtypes = [
    wintypes.HDC, ctypes.c_void_p, wintypes.UINT, ctypes.POINTER(ctypes.c_void_p), wintypes.HANDLE, wintypes.DWORD,
]
gdi32.CreateDIBSection.restype = wintypes.HBITMAP
gdi32.SelectObject.argtypes = [wintypes.HDC, wintypes.HGDIOBJ]
gdi32.SelectObject.restype = wintypes.HGDIOBJ
gdi32.DeleteObject.argtypes = [wintypes.HGDIOBJ]

GWL_EXSTYLE, GA_ROOT, ULW_ALPHA = -20, 2, 2
WS_EX_TOOLWINDOW, WS_EX_APPWINDOW, WS_EX_LAYERED, WS_EX_NOACTIVATE = 0x80, 0x40000, 0x80000, 0x08000000
HWND_TOPMOST = wintypes.HWND(-1)
SWP_NOSIZE, SWP_NOMOVE, SWP_NOACTIVATE = 0x1, 0x2, 0x10
user32.SetWindowPos.argtypes = [wintypes.HWND, wintypes.HWND, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int, wintypes.UINT]
user32.GetForegroundWindow.restype = wintypes.HWND
user32.SetForegroundWindow.argtypes = [wintypes.HWND]


def ventana_raiz(widget):
    widget.update_idletasks()
    return user32.GetAncestor(widget.winfo_id(), GA_ROOT)


def hacer_capturable(hwnd, transparente):
    """Ventana "de aplicación" (no de herramienta), para que salga en la lista de "Captura de ventana",
    y que nunca se activa: Minecraft conserva el foco aunque el orbe aparezca o lo muevas."""
    estilo = user32.GetWindowLongW(hwnd, GWL_EXSTYLE)
    estilo = (estilo & ~WS_EX_TOOLWINDOW) | WS_EX_APPWINDOW | WS_EX_NOACTIVATE
    estilo = estilo | WS_EX_LAYERED if transparente else estilo & ~WS_EX_LAYERED
    user32.SetWindowLongW(hwnd, GWL_EXSTYLE, estilo)
    return estilo


def area_pantallas():
    """Rectángulo que abarca todos los monitores: (x, y, ancho, alto)."""
    return tuple(user32.GetSystemMetrics(i) for i in (76, 77, 78, 79))


# ------------------------------------------------------------------------ Conexión
class ClienteBot(threading.Thread):
    """Escucha a bot.js en un hilo aparte: tkinter solo puede tocarse desde el principal."""

    def __init__(self, buzon):
        super().__init__(daemon=True)
        self.buzon = buzon

    def run(self):
        asyncio.run(self._bucle())

    async def _bucle(self):
        while True:
            try:
                async with websockets.connect(URI_BOT) as ws:
                    self.buzon.put("CONEXION:1")
                    async for mensaje in ws:
                        self.buzon.put(mensaje)
            except (OSError, websockets.WebSocketException):
                pass
            self.buzon.put("CONEXION:0")
            await asyncio.sleep(3)


# -------------------------------------------------------------------------- Widget
class VoiceOrb:
    def __init__(self):
        self.config = self.cargar_config()
        self.buzon = queue.Queue()
        self.conectado = self.alerta = self.hablando = self.escuchando = False
        self.texto = ""
        self.texto_desde = self.ultima_voz = 0.0
        self.ancla = (0, 0)

        self.raiz = tk.Tk()
        self.raiz.title(f"{NOMBRE} Orbe")
        self.raiz.overrideredirect(True)
        self.raiz.attributes("-topmost", True)
        self.raiz.configure(cursor="hand2", bg="#000000")
        self.escala = self.raiz.winfo_fpixels("1i") / 96
        self.lienzo = tk.Label(self.raiz, bd=0, highlightthickness=0, bg="#000000")
        self.lienzo.pack()
        self.particulas = OrbeLuna()
        self.subtitulos = Subtitulos()
        self.hwnd = ventana_raiz(self.raiz)
        self.crear_menu()
        self.aplicar_tamano()
        self.aplicar_fondo()

        for widget in (self.raiz, self.lienzo):
            widget.bind("<ButtonPress-1>", self.empezar_arrastre)
            widget.bind("<B1-Motion>", self.arrastrar)
            widget.bind("<ButtonRelease-1>", lambda _e: self.guardar_config())
            widget.bind("<ButtonPress-3>", self.abrir_menu)

        ClienteBot(self.buzon).start()
        self.ultimo_cuadro = time.monotonic()
        self.mantener_encima()
        self.cuadro()

    # ------------------------------------------------------------- Configuración
    @staticmethod
    def cargar_config():
        config = {"x": None, "y": None, "tamano": "Mediano", "globo": False, "fondo": "transparente"}
        try:
            guardado = json.loads(ARCHIVO_CONFIG.read_text(encoding="utf-8"))
            config.update({k: v for k, v in guardado.items() if k in config})
        except (OSError, ValueError, AttributeError):
            pass
        if config["tamano"] not in TAMANOS:
            config["tamano"] = "Mediano"
        if config["fondo"] not in FONDOS:
            config["fondo"] = "transparente"
        if not all(isinstance(config[k], int) for k in ("x", "y")):
            config["x"] = config["y"] = None
        return config

    def guardar_config(self):
        try:
            # Se conservan las claves que solo usa el panel (por ejemplo "activo").
            try:
                guardado = json.loads(ARCHIVO_CONFIG.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                guardado = {}
            guardado.update(self.config)
            ARCHIVO_CONFIG.write_text(json.dumps(guardado, indent=2, ensure_ascii=False), encoding="utf-8")
        except OSError as error:
            print(f"[Orbe] No pude guardar la configuración: {error}")

    # -------------------------------------------------------------- Menú, tamaño y fondo
    def crear_menu(self):
        self.var_globo = tk.BooleanVar(value=self.config["globo"])
        self.var_tamano = tk.StringVar(value=self.config["tamano"])
        self.var_fondo = tk.StringVar(value=self.config["fondo"])
        self.menu = tk.Menu(self.raiz, tearoff=0)
        self.menu.add_checkbutton(label="Mostrar subtítulos", variable=self.var_globo, command=self.cambiar_globo)
        tamanos = tk.Menu(self.menu, tearoff=0)
        for nombre in TAMANOS:
            tamanos.add_radiobutton(label=nombre, value=nombre, variable=self.var_tamano, command=self.cambiar_tamano)
        self.menu.add_cascade(label="Tamaño", menu=tamanos)
        fondos = tk.Menu(self.menu, tearoff=0)
        for valor, texto in (("transparente", "Transparente"), ("oscuro", "Oscuro (si no se captura bien)"), ("verde", "Verde (chroma key)")):
            fondos.add_radiobutton(label=texto, value=valor, variable=self.var_fondo, command=self.cambiar_fondo)
        self.menu.add_cascade(label="Fondo", menu=fondos)
        self.menu.add_separator()
        self.menu.add_command(label="Cerrar", command=self.raiz.destroy)

    def abrir_menu(self, evento):
        # Un menú necesita que su ventana esté activa para cerrarse bien; al terminar, el foco vuelve al juego.
        anterior = user32.GetForegroundWindow()
        user32.SetForegroundWindow(self.hwnd)
        try:
            self.menu.tk_popup(evento.x_root, evento.y_root)
        finally:
            self.menu.grab_release()
            if anterior and anterior != self.hwnd:
                user32.SetForegroundWindow(anterior)

    def cambiar_globo(self):
        self.config["globo"] = self.var_globo.get()
        self.guardar_config()

    def cambiar_tamano(self):
        anterior_ancho, anterior_alto = self.ancho, self.alto
        self.config["tamano"] = self.var_tamano.get()
        self.aplicar_tamano()
        # Crece o encoge desde el centro.
        self.config["x"] += (anterior_ancho - self.ancho) // 2
        self.config["y"] += (anterior_alto - self.alto) // 2
        self.colocar()
        self.guardar_config()

    def cambiar_fondo(self):
        self.config["fondo"] = self.var_fondo.get()
        self.aplicar_fondo()
        self.guardar_config()

    def aplicar_tamano(self):
        self.lado = round(TAMANOS[self.config["tamano"]] * self.escala)
        self.ancho = round(self.lado * ANCHO_TEXTO)
        self.alto_texto = round(self.lado * ALTO_TEXTO)
        self.alto = self.lado + self.alto_texto
        self.izquierda = (self.ancho - self.lado) // 2
        self.particulas.redimensionar(self.lado, self.escala)
        self.subtitulos.preparar(self.ancho, self.alto_texto, self.escala)
        self.foto = ImageTk.PhotoImage(Image.new("RGB", (self.ancho, self.alto)))
        self.lienzo.configure(image=self.foto, width=self.ancho, height=self.alto)
        x0, y0, ancho, alto = area_pantallas()
        x, y = self.config["x"], self.config["y"]
        if x is None:
            x = self.raiz.winfo_screenwidth() - self.ancho - 40
            y = self.raiz.winfo_screenheight() - self.alto - 80
        # Si se desconectó un monitor, vuelve a una zona visible.
        self.config["x"] = max(x0, min(x, x0 + ancho - self.ancho))
        self.config["y"] = max(y0, min(y, y0 + alto - self.alto))
        self.colocar()

    def aplicar_fondo(self):
        transparente = FONDOS[self.config["fondo"]] is None
        # Al mostrarse, Windows activaría el orbe y Minecraft perdería el foco (la V y el ratón dejarían de ir al juego):
        # se recuerda qué ventana lo tenía y se le devuelve.
        anterior = user32.GetForegroundWindow()
        # Tk vuelve a poner sus estilos al mostrar la ventana: se aplican los nuestros justo después.
        self.raiz.withdraw()
        hacer_capturable(self.hwnd, transparente)
        self.raiz.deiconify()

        def terminar():
            hacer_capturable(self.hwnd, transparente)
            if transparente:
                self.raiz.attributes("-transparentcolor", "#%02x%02x%02x" % CLAVE)
            if anterior and anterior != self.hwnd and user32.GetForegroundWindow() == self.hwnd:
                user32.SetForegroundWindow(anterior)
        self.raiz.after(50, terminar)
        color = "#%02x%02x%02x" % (CLAVE if transparente else FONDOS[self.config["fondo"]])
        self.raiz.configure(bg=color)
        self.lienzo.configure(bg=color)
        self.raiz.attributes("-transparentcolor", color if transparente else "")
        self.colocar()

    def colocar(self):
        self.raiz.geometry(f"{self.ancho}x{self.alto}+{self.config['x']}+{self.config['y']}")

    def mantener_encima(self):
        """Minecraft sin bordes puede taparlo al recuperar el foco. Se sube encima SIN activarlo (no roba el foco)."""
        user32.SetWindowPos(self.hwnd, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE)
        self.raiz.after(2000, self.mantener_encima)

    # ------------------------------------------------------------------ Arrastre
    def empezar_arrastre(self, evento):
        self.ancla = (evento.x_root - self.config["x"], evento.y_root - self.config["y"])

    def arrastrar(self, evento):
        self.config["x"] = evento.x_root - self.ancla[0]
        self.config["y"] = evento.y_root - self.ancla[1]
        self.colocar()

    # ------------------------------------------------------------------ Mensajes
    def procesar_mensajes(self, ahora):
        while True:
            try:
                mensaje = self.buzon.get_nowait()
            except queue.Empty:
                return
            clave, _, valor = mensaje.partition(":")
            if clave == "EMOCION":
                self.alerta = valor == "ALERTA"
            elif clave == "HABLANDO":
                self.hablando = valor == "1"
                self.ultima_voz = ahora
            elif clave == "ESCUCHANDO":
                self.escuchando = valor == "1"
            elif clave == "DECIR":
                self.texto = valor.strip()
                self.texto_desde = self.ultima_voz = ahora
            elif clave == "CONEXION":
                self.conectado = valor == "1"
                if not self.conectado:
                    self.alerta = self.hablando = self.escuchando = False

    def estado(self):
        if not self.conectado:
            return "DESCONECTADO"
        if self.escuchando:
            return "ESCUCHANDO"
        if self.hablando:
            return "HABLANDO"
        return "ALERTA" if self.alerta else "NORMAL"

    def componer(self, ahora, dt):
        """Cuadro completo: esfera arriba y subtítulos debajo. Devuelve (luz premultiplicada, opacidad)."""
        luz = np.zeros((self.alto, self.ancho, 3), dtype=np.float32)
        opacidad = np.zeros((self.alto, self.ancho), dtype=np.float32)
        luz_esfera, opacidad_esfera = self.particulas.dibujar(self.estado(), dt)
        zona = (slice(0, self.lado), slice(self.izquierda, self.izquierda + self.lado))
        luz[zona] = luz_esfera
        opacidad[zona] = np.maximum(opacidad_esfera, self.particulas.agarre)
        if self.hablando:
            self.ultima_voz = ahora
        if self.config["globo"] and self.texto and ahora - self.ultima_voz < OCULTAR_TEXTO_S:
            letras = min(len(self.texto), int((ahora - self.texto_desde) * 38) + 1)
            capa = self.subtitulos.capa_para(self.texto, letras, self.particulas.color_medio())
            if capa:
                luz_texto, opacidad_texto = capa
                abajo = slice(self.lado, self.alto)
                luz[abajo] = luz_texto + luz[abajo] * (1 - opacidad_texto[..., None])
                opacidad[abajo] = opacidad_texto + opacidad[abajo] * (1 - opacidad_texto)
        return luz, opacidad

    def cuadro(self):
        ahora = time.monotonic()
        dt = min(ahora - self.ultimo_cuadro, 0.1)
        self.ultimo_cuadro = ahora
        self.procesar_mensajes(ahora)
        luz, opacidad = self.componer(ahora, dt)
        fondo = FONDOS[self.config["fondo"]]
        color = np.array(fondo or BORDE_PUNTOS, dtype=np.float32) / 255
        rgb = (np.clip(luz + color * (1 - opacidad[..., None]), 0, 1) * 255).astype(np.uint8)
        if fondo is None:
            rgb[opacidad < UMBRAL_CLAVE] = CLAVE  # estos píxeles no se dibujan: se ve lo que hay detrás
        self.foto.paste(Image.fromarray(rgb))
        gastado = (time.monotonic() - ahora) * 1000
        fps = FPS_REPOSO if self.estado() in ("NORMAL", "DESCONECTADO") else FPS
        self.raiz.after(max(1, round(1000 / fps - gastado)), self.cuadro)


def main():
    try:
        ctypes.windll.shcore.SetProcessDpiAwareness(1)  # nítido con escalado de Windows
    except OSError:
        pass
    orbe = VoiceOrb()
    try:
        orbe.raiz.mainloop()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
