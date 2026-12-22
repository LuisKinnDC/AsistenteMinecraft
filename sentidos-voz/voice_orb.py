"""Luna AI - Orbe de voz: esfera de partículas flotante con los subtítulos debajo, encima de Minecraft.

  Click izquierdo + arrastrar : mover (recuerda la posición)
  Click derecho               : menú (subtítulos, tamaño, fondo, cerrar)

Para el directo, captura esta ventana ("Luna Orbe") con "Captura de ventana" en TikTok LIVE Studio u OBS.
Por defecto el fondo es transparente en tu pantalla; en la captura sale negro (quítalo con el filtro "Color key"
o déjalo como tarjeta oscura). También hay fondo "oscuro" y "verde" (chroma key): clic derecho > Fondo, o la pestaña
Orbe del panel. Con el fondo transparente, para arrastrarlo pincha sobre los puntos o sobre los subtítulos.
El orbe nunca toma el foco: Minecraft lo conserva aunque el orbe aparezca o lo arrastres.

Minecraft debe estar en modo ventana o pantalla completa sin bordes.

La esfera es una adaptación a Python de "Particles Orb", de VoiceOrbs (https://github.com/amunozdev/voiceorbs).
Copyright (c) 2026 Alexis Munoz, licencia MIT:

  Permission is hereby granted, free of charge, to any person obtaining a copy of this software
  and associated documentation files (the "Software"), to deal in the Software without
  restriction, including without limitation the rights to use, copy, modify, merge, publish,
  distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the
  Software is furnished to do so, subject to the following conditions: The above copyright notice
  and this permission notice shall be included in all copies or substantial portions of the
  Software. THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED,
  INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE
  AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
  DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
  OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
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
FPS = 40
OCULTAR_TEXTO_S = 6.0

# Colores de la esfera (los de VoiceOrbs: lila -> índigo) y los de alerta.
COLOR_DESDE, COLOR_HASTA = (240, 171, 252), (129, 140, 248)
ALERTA_DESDE, ALERTA_HASTA = (251, 113, 133), (244, 63, 94)

# Parámetros de cada estado (los de "Particles Orb"). Nuestros estados -> los del orbe:
# NORMAL = idle, ESCUCHANDO = listening, HABLANDO = speaking, ALERTA = error, DESCONECTADO = connecting (anillo).
NOMBRES = ("spin", "breathe", "drift", "ripple", "swell", "flow", "swirl", "pulse", "pulse_rate", "ring", "jitter", "shake", "alpha")
PARAMETROS = {
    "NORMAL": (0.14, 0.05, 1, 0, 0.04, 0, 0, 0, 1, 0, 0, 0, 0.72),
    "ESCUCHANDO": (0.55, 0.012, 0, 1, 0.12, 0, 0, 0, 1, 0, 0, 0, 0.92),
    "HABLANDO": (0.24, 0.01, 0, 0, 0.06, 1, 1, 0, 1, 0, 0.6, 0, 0.94),
    "ALERTA": (0.08, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0.7, 1, 0.85),
    "DESCONECTADO": (0.3, 0.02, 0.2, 0, 0, 0, 0, 0.06, 0.5, 1, 0, 0, 0.8),
}
VELOCIDAD_CAMBIO = 6  # rapidez con que se mezcla un estado con el siguiente

N = 720
ANGULO_X = 0.32
DOS_PI = math.pi * 2


def acercar(actual, meta, ritmo, dt):
    return actual + (meta - actual) * (1 - math.exp(-ritmo * dt))


def onda(x):
    return 0.5 - 0.5 * math.cos(x)


class Particulas:
    """Esfera de 720 puntos (espiral de Fibonacci) que gira, respira y reacciona a la voz.

    Devuelve cada cuadro como luz (RGB premultiplicada) y opacidad, con mezcla aditiva como el original.
    """

    def __init__(self):
        i = np.arange(N, dtype=np.float32)
        y = 1 - (i / (N - 1)) * 2
        r = np.sqrt(1 - y * y)
        theta = math.pi * (3 - math.sqrt(5)) * i
        self.sx, self.sy, self.sz = np.cos(theta) * r, y, np.sin(theta) * r
        self.anillo = (i * 0.61803398875) % 1
        self.semilla = ((i * 0.7548776662) % 1) * DOS_PI
        self.tono = ((i * 0.5436890126) % 1)
        tono_cubeta = (np.minimum(5, np.floor(self.tono * 6)) + 0.5) / 6  # 6 tonos, como el original
        self.mezcla_tono = tono_cubeta[:, None].astype(np.float32)
        self.tabla = {e: np.array(v, dtype=np.float64) for e, v in PARAMETROS.items()}
        self.pesos = {e: float(e == "DESCONECTADO") for e in PARAMETROS}
        self.reloj = self.reloj_pulso = self.giro = self.fase_anillo = self.nivel = 0.0

    def redimensionar(self, lado, escala):
        self.lado = lado
        self.escala = escala
        k = max(2, math.ceil(2.4 * escala) + 1)
        oy, ox = np.mgrid[-k:k + 1, -k:k + 1]
        self.desp_x, self.desp_y = ox.ravel(), oy.ravel()
        centro = lado / 2
        yy, xx = np.mgrid[0:lado, 0:lado]
        # Casi invisible, pero con opacidad > 0 dentro del círculo: así se puede agarrar con el ratón.
        self.agarre = np.where(np.hypot(xx - centro, yy - centro) < centro * 0.8, 2 / 255, 0).astype(np.float32)

    @staticmethod
    def energia(estado, t):
        if estado == "ESCUCHANDO":
            return 0.4 + 0.32 * onda(t * 17) + 0.18 * onda(t * 8.2 + 3)
        if estado == "HABLANDO":
            return 0.3 + 0.24 * onda(t * 12.4) + 0.16 * onda(t * 6 + 1.2)
        return 0.0

    def dibujar(self, estado, dt):
        for e in self.pesos:
            self.pesos[e] = acercar(self.pesos[e], float(e == estado), VELOCIDAD_CAMBIO, dt)
        total = sum(self.pesos.values())
        for e in self.pesos:
            self.pesos[e] /= total
        p = dict(zip(NOMBRES, sum(self.pesos[e] * self.tabla[e] for e in self.pesos).tolist()))
        meta = sum(w * self.energia(e, self.reloj) for e, w in self.pesos.items())
        self.nivel = acercar(self.nivel, meta, 14 if meta > self.nivel else 4, dt)
        nivel = self.nivel

        self.reloj += dt
        self.reloj_pulso += dt * p["pulse_rate"]
        self.giro += dt * p["spin"] * (1 + p["ripple"] * nivel * 1.8)
        self.fase_anillo = (self.fase_anillo + dt * 0.7) % DOS_PI
        t, pt = self.reloj + 1.7, self.reloj_pulso + 1.7
        lado, esc = self.lado, self.escala
        centro = lado / 2
        pequeno = min(1, lado / esc / 140)
        escala_punto = (0.55 + 0.45 * pequeno) * esc
        escala_alfa = pequeno * pequeno
        radio_base = centro * 0.62

        latido = math.sin(pt * 2.6) * 0.5 + 0.5
        contraccion = p["pulse"] * (0.06 + 0.12 * latido ** 3)
        radio = radio_base * (1 + p["breathe"] * math.sin(t * 1.1) + nivel * p["swell"] - contraccion)
        temblor = p["shake"] * radio * 0.05
        temblor_x = temblor * (math.sin(t * 26) + 0.5 * math.sin(t * 15.7))
        temblor_y = temblor * (math.cos(t * 22.5) + 0.5 * math.sin(t * 13.1))
        deriva = p["drift"] * radio * 0.055
        agitacion = p["jitter"] * radio * (0.012 + nivel * 0.07)
        ondulacion = p["ripple"] * (0.04 + nivel * 0.22)
        pulso = p["pulse"] * 0.16 * (0.4 + 0.6 * latido)
        flujo = p["flow"] * (0.18 + nivel * 0.4)
        remolino = p["swirl"] * (0.35 + nivel * 0.9)
        peso_anillo = min(1.0, max(0.0, p["ring"]))
        respiro_anillo = 1 + p["pulse"] * 0.4 * math.sin(pt * 2.6)

        sx, sy, sz, semilla = self.sx, self.sy, self.sz, self.semilla
        giro = self.giro + remolino * np.sin(sy * 2.4 + t * 1.6) if remolino > 0.002 else self.giro
        cos_y, sen_y = np.cos(giro), np.sin(giro)
        x1 = sx * cos_y - sz * sen_y
        z1 = sx * sen_y + sz * cos_y
        y1 = sy * math.cos(ANGULO_X) - z1 * math.sin(ANGULO_X)
        z2 = sy * math.sin(ANGULO_X) + z1 * math.cos(ANGULO_X)
        profundidad = (z2 + 1) / 2
        perspectiva = 0.65 + profundidad * 0.45
        radio_punto = np.full(N, radio, dtype=np.float32)
        if ondulacion > 0.002:
            radio_punto *= 1 + ondulacion * (0.5 + 0.5 * np.sin(sy * 4.5 - t * 6.5))
        if pulso > 0.002:
            radio_punto *= 1 - pulso * (0.5 + 0.5 * np.sin(self.anillo * DOS_PI + pt * 3.1))
        if flujo > 0.002:
            corriente = 0.5 + 0.5 * np.sin(semilla * 3 - t * 3.4)
            radio_punto *= 1 - flujo * corriente * corriente
        ox = np.full(N, temblor_x, dtype=np.float32)
        oy = np.full(N, temblor_y, dtype=np.float32)
        if deriva > 0.01:
            ox += deriva * (np.sin(t * 0.55 + semilla * 3.7) + 0.5 * np.sin(t * 1.3 + semilla * 1.3))
            oy += deriva * (np.cos(t * 0.62 + semilla * 2.9) + 0.5 * np.sin(t * 1.05 + semilla * 5.1))
        if agitacion > 0.01:
            ox += agitacion * np.sin(t * 14 + semilla * 9.3)
            oy += agitacion * np.cos(t * 17 + semilla * 6.1)
        x = centro + x1 * radio_punto * perspectiva + ox
        y = centro + y1 * radio_punto * perspectiva + oy
        alfa = 0.12 + profundidad * profundidad * 0.78
        punto = 0.6 + profundidad * 1.5
        if peso_anillo > 0.004:
            angulo = np.arange(N) / N * DOS_PI + self.fase_anillo + 0.05 * np.sin(t * 1.3 + semilla)
            radio_anillo = centro * (0.58 + 0.13 * self.anillo) * (1 + 0.05 * np.sin(t + semilla * 1.7)) * respiro_anillo
            x += (centro + np.cos(angulo) * radio_anillo - x) * peso_anillo
            y += (centro + np.sin(angulo) * radio_anillo - y) * peso_anillo
            alfa += (0.35 + self.tono * 0.5 - alfa) * peso_anillo
            punto += (0.75 + self.tono * 0.9 - punto) * peso_anillo
        radio_dibujo = punto * escala_punto
        alfa = np.clip(alfa * escala_alfa * p["alpha"], 0, 1)

        # Color de cada punto: su tono entre lila e índigo (o rojo en alerta).
        alerta = self.pesos["ALERTA"]
        desde = np.array([c + (d - c) * alerta for c, d in zip(COLOR_DESDE, ALERTA_DESDE)], dtype=np.float32) / 255
        hasta = np.array([c + (d - c) * alerta for c, d in zip(COLOR_HASTA, ALERTA_HASTA)], dtype=np.float32) / 255
        colores = desde + (hasta - desde) * self.mezcla_tono

        # Cada punto es un disco suavizado que suma luz (como globalCompositeOperation = "lighter").
        celda_x = np.floor(x).astype(np.int32)[:, None] + self.desp_x
        celda_y = np.floor(y).astype(np.int32)[:, None] + self.desp_y
        distancia = np.hypot(celda_x + 0.5 - x[:, None], celda_y + 0.5 - y[:, None])
        cobertura = np.clip(radio_dibujo[:, None] - distancia + 0.5, 0, 1) * alfa[:, None]
        dentro = (celda_x >= 0) & (celda_x < lado) & (celda_y >= 0) & (celda_y < lado) & (cobertura > 0)
        indice = (celda_y * lado + celda_x)[dentro]
        peso = cobertura[dentro]
        de_quien = np.nonzero(dentro)[0]
        total = lado * lado
        opacidad = np.bincount(indice, weights=peso, minlength=total)
        luz = np.stack([np.bincount(indice, weights=peso * colores[de_quien, c], minlength=total) for c in range(3)], axis=-1)
        opacidad = np.clip(opacidad, 0, 1).reshape(lado, lado).astype(np.float32)
        luz = np.minimum(np.clip(luz, 0, 1).reshape(lado, lado, 3).astype(np.float32), opacidad[..., None])
        return luz, opacidad

    def color_medio(self):
        alerta = self.pesos["ALERTA"]
        return tuple(round(((a + (c - a) * alerta) + (b + (d - b) * alerta)) / 2)
                     for a, b, c, d in zip(COLOR_DESDE, COLOR_HASTA, ALERTA_DESDE, ALERTA_HASTA))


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
        self.particulas = Particulas()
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
        config = {"x": None, "y": None, "tamano": "Mediano", "globo": True, "fondo": "transparente"}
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
        self.raiz.after(max(1, round(1000 / FPS - gastado)), self.cuadro)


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
