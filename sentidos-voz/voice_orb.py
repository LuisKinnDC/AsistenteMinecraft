"""Luna AI - Voice Orb: ondas flotantes estilo Siri con subtítulos, encima de Minecraft.

  Click izquierdo + arrastrar : mover (recuerda la posición)
  Click derecho               : menú (globo, tamaño, cerrar)

Minecraft debe estar en modo ventana o pantalla completa sin bordes.

La animación es una adaptación a Python de "Siri Wave Line", de VoiceOrbs
(https://github.com). Copyright (c) 2026 Alexis Munoz, licencia MIT:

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

NOMBRE = os.environ.get("ASISTENTE_NOMBRE", "").strip() or "Luna"

URI_BOT = os.environ.get("LUNA_WS", "ws://localhost:8080")
ARCHIVO_CONFIG = Path(os.environ.get("LUNA_ORB_CONFIG", Path(__file__).resolve().parent / "orb_config.json"))

TAMANOS = {"Pequeño": 200, "Mediano": 280, "Grande": 400}  # ancho en píxeles
PROPORCION = 0.72  # alto / ancho
FPS = 40
OCULTAR_GLOBO_S = 6.0
OSCURIDAD_FONDO = 0.42  # sombra suave detrás de las ondas, para que se vean de día (0 = sin sombra)

# Degradado de las ondas por estado: (color inicial, color final)
CIAN_FUCSIA = ((34, 211, 238), (232, 121, 249))
COLORES = {
    "NORMAL": CIAN_FUCSIA,
    "ESCUCHANDO": CIAN_FUCSIA,
    "HABLANDO": CIAN_FUCSIA,
    "ALERTA": ((251, 113, 133), (244, 63, 94)),
    "DESCONECTADO": ((128, 140, 150), (160, 150, 165)),
}

NOMBRES = ("amp", "amp_nivel", "frec", "frec_nivel", "flujo", "apertura", "ancho", "vaiven", "temblor",
           "linea", "brillo", "relleno", "f0", "f1", "f2", "f3")
PARAMETROS = {
    "NORMAL": (0.035, 0, 1.6, 0, 0.7, 0.35, 1.5, 0.35, 0, 0.6, 1, 0.22, 1, 0.7, 0.5, 0.35),
    "ESCUCHANDO": (0.06, 0.5, 2.6, 1.6, 2.4, 0.55, 1, 0.3, 0, 0.35, 1, 0.26, 1, 0.8, 0.65, 0.5),
    "HABLANDO": (0.06, 0.6, 2.8, 3.2, 3.4, 1, 1.05, 0.3, 0, 0.25, 1, 0.3, 1, 0.9, 0.8, 0.7),
    "ALERTA": (0.13, 0, 7.5, 0, 4, 0.2, 0.55, 0, 0.8, 0.45, 1, 0.3, 1, 0.8, 0.6, 0.45),
    "DESCONECTADO": (0.006, 0, 1.2, 0, 0.2, 0.2, 1.8, 0, 0, 0.35, 0.45, 0.15, 1, 0.3, 0.2, 0.1),
}
VELOCIDAD_CAMBIO = {"NORMAL": 5, "DESCONECTADO": 5, "ALERTA": 10}  # el resto, 14


def acercar(actual, meta, ritmo, dt):
    return actual + (meta - actual) * (1 - math.exp(-ritmo * dt))


def onda(x):
    return 0.5 - 0.5 * math.cos(x)
class Ondas:
    """Calcula cada cuadro como imagen BGRA con alfa premultiplicado (lo que espera Windows)."""

    CURVAS = 4
    CENTROS = (-0.35, 0.4, 0.05, -0.7)
    FRECUENCIAS = (1, 1.3, 0.75, 1.55)
    FLUJOS = (1, 1.2, 0.85, 1.4)
    VAIVENES = (1.3, 1.7, 2.1, 1.1)
    SEMILLAS = (0.3, 2.1, 4.2, 5.4)

    def __init__(self):
        self.tabla = {e: np.array(v, dtype=np.float64) for e, v in PARAMETROS.items()}
        self.colores = {e: np.array(v, dtype=np.float64) / 255 for e, v in COLORES.items()}
        self.pesos = {e: float(e == "DESCONECTADO") for e in PARAMETROS}
        self.fase = 0.0
        self.nivel = 0.0
        self.frec = 1.6
        self.amps = [0.0] * self.CURVAS
        self.centros = [c * 0.35 for c in self.CENTROS]
        self.fases = list(self.SEMILLAS)

    def redimensionar(self, ancho, alto):
        self.unidad = ancho / 168
        self.medio = ancho * 0.5
        margen = ancho * 0.04
        u = np.clip((np.arange(ancho) + 0.5 - margen) / (ancho - 2 * margen), 0, 1).astype(np.float32)
        self.xn = (u * 2 - 1) * 2
        self.borde = (1 - (u * 2 - 1) ** 2) ** 2
        self.desvanecido = np.interp(u, [0, 0.18, 0.5, 0.82, 1], [0, 0.55, 1, 0.55, 0]).astype(np.float32)
        self.dy = np.abs(np.arange(alto) + 0.5 - alto / 2).astype(np.float32)[:, None]
        # Sombra elíptica muy suave; también es la zona que se puede agarrar con el mouse.
        x = np.linspace(-1, 1, ancho, dtype=np.float32)[None, :]
        y = np.linspace(-1, 1, alto, dtype=np.float32)[:, None]
        caida = np.clip(1 - (x * x + y * y), 0, 1)
        self.sombra = OSCURIDAD_FONDO * caida**1.5
        self.agarre = np.where(caida > 0.1, 2 / 255, 0).astype(np.float32)  # alfa 0 dejaría pasar los clicks

    @staticmethod
    def energia(estado, t):
        if estado == "ESCUCHANDO":
            return 0.4 + 0.32 * onda(t * 17) + 0.18 * onda(t * 8.2 + 3)
        if estado == "HABLANDO":
            return 0.3 + 0.24 * onda(t * 12.4) + 0.16 * onda(t * 6 + 1.2)
        return 0.2 if estado == "ALERTA" else 0.0

    def avanzar(self, estado, dt):
        """Mezcla los estados de forma continua: nunca hay saltos entre animaciones."""
        ritmo = VELOCIDAD_CAMBIO.get(estado, 14)
        for e in self.pesos:
            self.pesos[e] = acercar(self.pesos[e], float(e == estado), ritmo, dt)
        total = sum(self.pesos.values())
        for e in self.pesos:
            self.pesos[e] /= total
        self.fase += dt
        meta = sum(p * self.energia(e, self.fase) for e, p in self.pesos.items())
        self.nivel = acercar(self.nivel, meta, 14 if meta > self.nivel else 4, dt)

        p = dict(zip(NOMBRES, sum(self.pesos[e] * self.tabla[e] for e in self.pesos).tolist()))
        self.frec = acercar(self.frec, p["frec"] + p["frec_nivel"] * self.nivel, 6, dt)
        base = p["amp"] + p["amp_nivel"] * self.nivel
        for i in range(self.CURVAS):
            meta = base * p[f"f{i}"]
            self.amps[i] = acercar(self.amps[i], meta, 12 if meta > self.amps[i] else 5, dt)
            self.centros[i] = acercar(self.centros[i], p["apertura"] * self.CENTROS[i], 10, dt)
            self.fases[i] += dt * p["flujo"] * self.FLUJOS[i]
        return p

    def paleta(self):
        a, b = sum(self.pesos[e] * self.colores[e] for e in self.pesos)
        return a, b, (a + b) / 2, (a * 0.75 + b * 0.25) * 0.8 + 0.2

    def dibujar(self, estado, dt):
        p = self.avanzar(estado, dt)
        colores = self.paleta()
        alto, ancho = self.sombra.shape
        luz = np.zeros((alto, ancho, 3), dtype=np.float32)
        alfa = np.zeros((alto, ancho), dtype=np.float32)

        def sumar(color, capa):
            """Mezcla aditiva ('lighter'): donde se cruzan las ondas, brillan más."""
            nonlocal alfa
            alfa += capa
            for c in range(3):
                luz[..., c] += capa * float(color[c])

        u = self.unidad
        grosor_base = np.clip(0.5 * u + 0.5 - self.dy, 0, 1)
        sumar(colores[2], grosor_base * self.desvanecido * (p["linea"] * p["brillo"]))

        for k in range(self.CURVAS):
            vaiven = 1 - p["vaiven"] * (0.5 + 0.5 * math.sin(self.fase * self.VAIVENES[k] + self.SEMILLAS[k]))
            temblor = 1 + p["temblor"] * (
                0.6 * math.sin(self.fase * 31 + k * 1.7) + 0.4 * math.sin(self.fase * 47 + k * 2.9)
            )
            amplitud = self.amps[k] * vaiven * temblor * self.medio
            if abs(amplitud) < 0.05:
                continue
            envolvente = 2 / (2 + ((self.xn - self.centros[k]) / max(0.2, p["ancho"])) ** 4)
            y = amplitud * envolvente**2 * self.borde * np.sin(self.frec * self.FRECUENCIAS[k] * self.xn - self.fases[k])
            # Distancia de cada píxel a la curva y a su reflejo, corregida por la pendiente.
            pendiente = np.sqrt(1 + np.gradient(y) ** 2)
            separacion = self.dy - np.abs(y)
            distancia = np.abs(separacion) / pendiente

            relleno = np.clip(0.5 - separacion, 0, 1) * np.clip(np.abs(y), 0, 1)
            resplandor = np.exp(-((distancia / (2.6 * u)) ** 2)) * self.desvanecido
            trazo = np.clip(0.55 * u + 0.5 - distancia, 0, 1) * self.desvanecido
            color = colores[k]
            sumar(color, relleno * (p["relleno"] * p["brillo"]) + resplandor * (0.2 * p["brillo"]))
            sumar(color * 0.7 + 0.3, trazo * (0.85 * p["brillo"]))

        np.clip(alfa, 0, 1, out=alfa)
        np.clip(luz, 0, 1, out=luz)
        imagen = np.empty((alto, ancho, 4), dtype=np.uint8)
        # La sombra queda debajo: aporta opacidad, pero no color.
        # En reposo casi desaparece, para no manchar el paisaje.
        activo = 1 - self.pesos["NORMAL"] - self.pesos["DESCONECTADO"]
        total = np.maximum(alfa + self.sombra * (0.2 + 0.8 * activo) * (1 - alfa), self.agarre)
        for destino, origen in enumerate((2, 1, 0)):
            imagen[..., destino] = np.minimum(luz[..., origen], total) * 255
        imagen[..., 3] = np.ceil(total * 255)
        return imagen

    def color_borde(self):
        a, b, medio, _ = self.paleta()
        return "#%02x%02x%02x" % tuple(round(float(c) * 255) for c in medio)
# ------------------------------------------------- Transparencia por píxel (Win32)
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

GWL_EXSTYLE, WS_EX_LAYERED, GA_ROOT, ULW_ALPHA = -20, 0x80000, 2, 2


class VentanaTranslucida:
    """Pinta imágenes BGRA en una ventana de tkinter conservando el alfa de cada píxel."""

    def __init__(self, ventana):
        ventana.update_idletasks()
        self.hwnd = user32.GetAncestor(ventana.winfo_id(), GA_ROOT)
        estilo = user32.GetWindowLongW(self.hwnd, GWL_EXSTYLE)
        user32.SetWindowLongW(self.hwnd, GWL_EXSTYLE, estilo | WS_EX_LAYERED)
        self.dc = gdi32.CreateCompatibleDC(None)
        self.mapa = None
        self.original = None

    def redimensionar(self, ancho, alto):
        cabecera = BITMAPINFOHEADER(ctypes.sizeof(BITMAPINFOHEADER), ancho, -alto, 1, 32)  # alto negativo: de arriba abajo
        bits = ctypes.c_void_p()
        mapa = gdi32.CreateDIBSection(self.dc, ctypes.byref(cabecera), 0, ctypes.byref(bits), None, 0)
        if not mapa:
            raise ctypes.WinError(ctypes.get_last_error())
        anterior = gdi32.SelectObject(self.dc, mapa)
        if self.mapa:
            gdi32.DeleteObject(self.mapa)
        else:
            self.original = anterior
        self.mapa = mapa
        memoria = (ctypes.c_ubyte * (ancho * alto * 4)).from_address(bits.value)
        self.pixeles = np.frombuffer(memoria, dtype=np.uint8).reshape(alto, ancho, 4)
        self.tamano = wintypes.SIZE(ancho, alto)

    def pintar(self, imagen, x, y):
        self.pixeles[:] = imagen
        mezcla = BLENDFUNCTION(0, 0, 255, 1)
        user32.UpdateLayeredWindow(
            self.hwnd, None, ctypes.byref(wintypes.POINT(x, y)), ctypes.byref(self.tamano), self.dc,
            ctypes.byref(wintypes.POINT(0, 0)), 0, ctypes.byref(mezcla), ULW_ALPHA,
        )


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
    CLAVE = "#010203"  # color transparente del globo de texto
    FONDO_GLOBO = "#0c0a18"

    def __init__(self):
        self.config = self.cargar_config()
        self.buzon = queue.Queue()
        self.conectado = self.alerta = self.hablando = self.escuchando = False
        self.texto = ""
        self.texto_desde = self.ultima_voz = 0.0
        self.globo_dibujado = None
        self.ancla = (0, 0)

        self.raiz = tk.Tk()
        self.raiz.title(f"{NOMBRE} Voice Orb")
        self.raiz.overrideredirect(True)
        self.raiz.attributes("-topmost", True)
        self.raiz.configure(cursor="hand2")
        self.ondas = Ondas()
        self.ventana = VentanaTranslucida(self.raiz)
        self.crear_globo()
        self.crear_menu()
        self.aplicar_tamano()

        self.raiz.bind("<ButtonPress-1>", self.empezar_arrastre)
        self.raiz.bind("<B1-Motion>", self.arrastrar)
        self.raiz.bind("<ButtonRelease-1>", lambda _e: self.guardar_config())
        self.raiz.bind("<ButtonPress-3>", self.abrir_menu)

        ClienteBot(self.buzon).start()
        self.ultimo_cuadro = time.monotonic()
        self.mantener_encima()
        self.cuadro()

    # ------------------------------------------------------------- Configuración
    @staticmethod
    def cargar_config():
        config = {"x": None, "y": None, "tamano": "Mediano", "globo": True}
        try:
            guardado = json.loads(ARCHIVO_CONFIG.read_text(encoding="utf-8"))
            config.update({k: v for k, v in guardado.items() if k in config})
        except (OSError, ValueError, AttributeError):
            pass
        if config["tamano"] not in TAMANOS:
            config["tamano"] = "Mediano"
        if not all(isinstance(config[k], int) for k in ("x", "y")):
            config["x"] = config["y"] = None
        return config

    def guardar_config(self):
        try:
            ARCHIVO_CONFIG.write_text(json.dumps(self.config, indent=2, ensure_ascii=False), encoding="utf-8")
        except OSError as error:
            print(f"[Orbe] No pude guardar la posición: {error}")

    # -------------------------------------------------------------- Menú y tamaño
    def crear_menu(self):
        self.var_globo = tk.BooleanVar(value=self.config["globo"])
        self.var_tamano = tk.StringVar(value=self.config["tamano"])
        self.menu = tk.Menu(self.raiz, tearoff=0)
        self.menu.add_checkbutton(label="Mostrar globo de texto", variable=self.var_globo, command=self.cambiar_globo)
        tamanos = tk.Menu(self.menu, tearoff=0)
        for nombre in TAMANOS:
            tamanos.add_radiobutton(label=nombre, value=nombre, variable=self.var_tamano, command=self.cambiar_tamano)
        self.menu.add_cascade(label="Tamaño", menu=tamanos)
        self.menu.add_separator()
        self.menu.add_command(label="Cerrar", command=self.raiz.destroy)

    def abrir_menu(self, evento):
        try:
            self.menu.tk_popup(evento.x_root, evento.y_root)
        finally:
            self.menu.grab_release()

    def cambiar_globo(self):
        self.config["globo"] = self.var_globo.get()
        self.guardar_config()

    def cambiar_tamano(self):
        ancho, alto = self.ancho, self.alto
        self.config["tamano"] = self.var_tamano.get()
        nuevo = TAMANOS[self.config["tamano"]]
        # Crece o encoge desde el centro.
        self.config["x"] += (ancho - nuevo) // 2
        self.config["y"] += (alto - round(nuevo * PROPORCION)) // 2
        self.aplicar_tamano()
        self.guardar_config()

    def aplicar_tamano(self):
        self.ancho = TAMANOS[self.config["tamano"]]
        self.alto = round(self.ancho * PROPORCION)
        self.globo_dibujado = None
        x0, y0, ancho, alto = area_pantallas()
        x, y = self.config["x"], self.config["y"]
        if x is None:
            x = self.raiz.winfo_screenwidth() - self.ancho - 40
            y = self.raiz.winfo_screenheight() - self.alto - 120
        # Si se desconectó un monitor, vuelve a una zona visible.
        self.config["x"] = max(x0, min(x, x0 + ancho - self.ancho))
        self.config["y"] = max(y0, min(y, y0 + alto - self.alto))
        self.ondas.redimensionar(self.ancho, self.alto)
        self.ventana.redimensionar(self.ancho, self.alto)
        self.colocar()

    def colocar(self):
        self.raiz.geometry(f"{self.ancho}x{self.alto}+{self.config['x']}+{self.config['y']}")

    def mantener_encima(self):
        """Minecraft sin bordes puede taparlo al recuperar el foco."""
        self.raiz.attributes("-topmost", True)
        self.raiz.lift()
        if self.globo.state() == "normal":
            self.globo.lift()
        self.raiz.after(2000, self.mantener_encima)

    # ------------------------------------------------------------------ Arrastre
    def empezar_arrastre(self, evento):
        self.ancla = (evento.x_root - self.config["x"], evento.y_root - self.config["y"])

    def arrastrar(self, evento):
        self.config["x"] = evento.x_root - self.ancla[0]
        self.config["y"] = evento.y_root - self.ancla[1]
        self.colocar()
        self.globo_dibujado = None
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

    def cuadro(self):
        ahora = time.monotonic()
        dt = min(ahora - self.ultimo_cuadro, 0.1)
        self.ultimo_cuadro = ahora
        self.procesar_mensajes(ahora)
        self.ventana.pintar(self.ondas.dibujar(self.estado(), dt), self.config["x"], self.config["y"])
        self.actualizar_globo(ahora)
        gastado = (time.monotonic() - ahora) * 1000
        self.raiz.after(max(1, round(1000 / FPS - gastado)), self.cuadro)

    # ------------------------------------------------------------ Globo de texto
    def crear_globo(self):
        self.globo = tk.Toplevel(self.raiz)
        self.globo.title(f"{NOMBRE} Subtítulos")
        self.globo.overrideredirect(True)
        self.globo.configure(bg=self.CLAVE)
        self.globo.attributes("-topmost", True, "-alpha", 0.86, "-transparentcolor", self.CLAVE)
        self.globo.withdraw()
        self.lienzo = tk.Canvas(self.globo, bg=self.CLAVE, highlightthickness=0)
        self.lienzo.pack(fill="both", expand=True)

    def actualizar_globo(self, ahora):
        if self.hablando:
            self.ultima_voz = ahora
        if not (self.config["globo"] and self.texto and ahora - self.ultima_voz < OCULTAR_GLOBO_S):
            if self.globo.state() == "normal":
                self.globo.withdraw()
            self.globo_dibujado = None
            return
        # El texto aparece letra a letra, a ritmo de subtítulo.
        letras = min(len(self.texto), int((ahora - self.texto_desde) * 38) + 1)
        clave = (self.texto, letras, self.ondas.color_borde())
        if clave != self.globo_dibujado:
            self.dibujar_globo(letras, clave[2])
            self.globo_dibujado = clave

    def dibujar_globo(self, letras, borde):
        lienzo = self.lienzo
        lienzo.delete("all")
        ancho_texto = round(self.ancho * 1.15)
        margen, pico = 16, 12
        fuente = ("Segoe UI Semibold", -max(14, round(self.ancho * 0.06)))

        # Se mide el texto completo para que el globo no cambie de tamaño mientras se escribe.
        medida = lienzo.create_text(0, 0, text=self.texto, font=fuente, width=ancho_texto, anchor="nw")
        x1, y1, x2, y2 = lienzo.bbox(medida)
        lienzo.delete(medida)
        ancho, alto = x2 - x1 + margen * 2, y2 - y1 + margen * 2

        x0, y0, _, total_alto = area_pantallas()
        a_la_izquierda = self.config["x"] - ancho - pico >= x0
        izquierda = 2 if a_la_izquierda else pico
        self.rectangulo_redondo(izquierda, 2, izquierda + ancho, 2 + alto, 16, fill=self.FONDO_GLOBO, outline=borde, width=2)
        medio = 2 + alto / 2
        base, punta = (izquierda + ancho, izquierda + ancho + pico - 2) if a_la_izquierda else (izquierda, 1)
        lienzo.create_polygon(base, medio - 8, punta, medio, base, medio + 8, fill=borde, outline="")
        lienzo.create_text(
            izquierda + margen, 2 + margen, text=self.texto[:letras], font=fuente, width=ancho_texto, anchor="nw", fill="#f5f2ff"
        )

        w, h = ancho + pico + 4, alto + 4
        x = self.config["x"] - w if a_la_izquierda else self.config["x"] + self.ancho
        y = max(y0, min(self.config["y"] + (self.alto - h) // 2, y0 + total_alto - h))
        self.globo.geometry(f"{w}x{h}+{x}+{y}")
        if self.globo.state() != "normal":
            self.globo.deiconify()
            self.globo.lift()

    def rectangulo_redondo(self, x1, y1, x2, y2, r, **opciones):
        puntos = [
            x1 + r, y1, x1 + r, y1, x2 - r, y1, x2 - r, y1, x2, y1, x2, y1 + r, x2, y1 + r, x2, y2 - r, x2, y2 - r, x2, y2,
            x2 - r, y2, x2 - r, y2, x1 + r, y2, x1 + r, y2, x1, y2, x1, y2 - r, x1, y2 - r, x1, y1 + r, x1, y1 + r, x1, y1,
        ]
        self.lienzo.create_polygon(puntos, smooth=True, **opciones)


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
