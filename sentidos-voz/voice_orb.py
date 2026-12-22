"""Luna AI - Orbe de voz: un círculo de luz flotante, con subtítulos, encima de Minecraft.

  Click izquierdo + arrastrar : mover (recuerda la posición)
  Click derecho               : menú (globo, tamaño, cerrar)

Para el directo (TikTok LIVE Studio u OBS) el mismo orbe se sirve como página con fondo transparente:
  http://127.0.0.1:8090/orbe   ->  LIVE Studio: fuente «Enlace» (Link) · OBS: fuente «Navegador»
Así no hace falta capturar la ventana (las ventanas transparentes sin marco suelen dar error al capturarlas).

Minecraft debe estar en modo ventana o pantalla completa sin bordes.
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
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import numpy as np
import websockets

NOMBRE = os.environ.get("ASISTENTE_NOMBRE", "").strip() or "Luna"

URI_BOT = os.environ.get("LUNA_WS", "ws://localhost:8080")
CARPETA = Path(__file__).resolve().parent
ARCHIVO_CONFIG = Path(os.environ.get("LUNA_ORB_CONFIG", CARPETA / "orb_config.json"))
PAGINA_DIRECTO = CARPETA / "orbe.html"
PUERTO_WEB = int(os.environ.get("LUNA_ORB_WEB", "8090"))

TAMANOS = {"Pequeño": 140, "Mediano": 200, "Grande": 280}  # lado del orbe en píxeles
FPS = 40
OCULTAR_GLOBO_S = 6.0

# Degradado del anillo por estado: (color inicial, color final)
CIAN_FUCSIA = ((34, 211, 238), (232, 121, 249))
COLORES = {
    "NORMAL": CIAN_FUCSIA,
    "ESCUCHANDO": CIAN_FUCSIA,
    "HABLANDO": CIAN_FUCSIA,
    "ALERTA": ((251, 113, 133), (244, 63, 94)),
    "DESCONECTADO": ((128, 140, 150), (160, 150, 165)),
}
# Por estado: deformación del borde (base y con la voz), giro del color, brillo, respiración y temblor.
NOMBRES = ("amp", "amp_nivel", "giro", "brillo", "respira", "temblor")
PARAMETROS = {
    "NORMAL": (0.006, 0.0, 0.35, 0.8, 0.018, 0.0),
    "ESCUCHANDO": (0.01, 0.02, 0.9, 1.0, 0.01, 0.0),
    "HABLANDO": (0.012, 0.03, 1.3, 1.0, 0.01, 0.0),
    "ALERTA": (0.025, 0.015, 2.4, 1.0, 0.0, 0.6),
    "DESCONECTADO": (0.004, 0.0, 0.15, 0.4, 0.008, 0.0),
}
VELOCIDAD_CAMBIO = {"NORMAL": 5, "DESCONECTADO": 5, "ALERTA": 10}  # el resto, 14


def acercar(actual, meta, ritmo, dt):
    return actual + (meta - actual) * (1 - math.exp(-ritmo * dt))


def onda(x):
    return 0.5 - 0.5 * math.cos(x)


class Esfera:
    """Orbe circular: anillo de luz que se ondula con la voz, halo, interior translúcido y núcleo.

    Cada cuadro es una imagen BGRA con alfa premultiplicado (lo que espera Windows).
    """

    RADIO = 0.30                      # radio del anillo, en fracción del lado
    ONDAS = ((3, 1.0, 1.1), (5, 0.6, -1.6), (7, 0.35, 2.3))  # (lóbulos, peso, velocidad)

    def __init__(self):
        self.tabla = {e: np.array(v, dtype=np.float64) for e, v in PARAMETROS.items()}
        self.colores = {e: np.array(v, dtype=np.float64) / 255 for e, v in COLORES.items()}
        self.pesos = {e: float(e == "DESCONECTADO") for e in PARAMETROS}
        self.fase = self.giro = self.nivel = 0.0
        self.fases = [0.0, 2.1, 4.2]

    def redimensionar(self, lado):
        centro = (lado - 1) / 2
        y, x = np.mgrid[0:lado, 0:lado].astype(np.float32)
        self.dist = np.hypot(x - centro, y - centro) / lado   # 0 en el centro, 0.5 en el borde
        self.ang = np.arctan2(y - centro, x - centro)
        self.senos = [(np.sin(n * self.ang), np.cos(n * self.ang)) for n, _p, _v in self.ONDAS]
        self.px = 1 / lado
        # Casi invisible, pero con alfa > 0 dentro del círculo: así se puede agarrar con el ratón.
        self.agarre = np.where(self.dist < 0.42, 2 / 255, 0).astype(np.float32)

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
        self.giro += dt * p["giro"]
        for i, (_n, _peso, velocidad) in enumerate(self.ONDAS):
            self.fases[i] += dt * velocidad * (0.6 + 2.2 * self.nivel)
        return p

    def paleta(self):
        a, b = sum(self.pesos[e] * self.colores[e] for e in self.pesos)
        return a, b

    def dibujar(self, estado, dt):
        p = self.avanzar(estado, dt)
        a, b = self.paleta()
        # Forma del borde: tres ondas alrededor del círculo; con la voz crecen y giran más rápido.
        amplitud = p["amp"] + p["amp_nivel"] * self.nivel
        if p["temblor"]:
            amplitud *= 1 + p["temblor"] * (0.6 * math.sin(self.fase * 31) + 0.4 * math.sin(self.fase * 47))
        deformacion = 0
        for (seno, coseno), (_n, peso, _v), fase in zip(self.senos, self.ONDAS, self.fases):
            deformacion = deformacion + peso * (seno * math.cos(fase) + coseno * math.sin(fase))
        respira = p["respira"] * math.sin(self.fase * 1.7)
        radio = self.RADIO * (1 + respira + 0.09 * self.nivel)  # con la voz, late + amplitud * self.RADIO * deformacion
        d = self.dist - radio  # distancia (con signo) al anillo

        brillo = p["brillo"]
        anillo = np.exp(-(d / (2.2 * self.px)) ** 2) * brillo
        anillo2 = np.exp(-((self.dist - radio * 0.8) / (1.4 * self.px)) ** 2) * (0.35 * brillo)
        halo = np.exp(-(np.maximum(d, 0) / 0.055) ** 2) * (0.38 * brillo) * (self.dist > radio * 0.9)
        interior = np.clip(0.5 - d / self.px, 0, 1) * (0.2 + 0.1 * self.nivel)
        nucleo = np.exp(-(self.dist / (0.07 + 0.05 * self.nivel)) ** 2) * (0.45 + 0.45 * self.nivel) * brillo

        # Color según el ángulo: el degradado cian -> fucsia gira alrededor del anillo.
        t = (0.5 + 0.5 * np.sin(self.ang + self.giro))[..., None]
        color = a * (1 - t) + b * t
        fondo = color * 0.35 + 0.02  # interior oscuro con el tinte del color

        luz = (color * (anillo + anillo2 + halo)[..., None] + fondo * interior[..., None]
               + (color * 0.4 + 0.6) * nucleo[..., None])
        alfa = np.clip(anillo + anillo2 + halo + interior + nucleo, 0, 1)
        alfa = np.maximum(alfa, self.agarre)
        np.clip(luz, 0, 1, out=luz)
        imagen = np.empty(alfa.shape + (4,), dtype=np.uint8)
        for destino, origen in enumerate((2, 1, 0)):
            imagen[..., destino] = np.minimum(luz[..., origen], alfa) * 255
        imagen[..., 3] = np.ceil(alfa * 255)
        return imagen

    def color_borde(self):
        a, b = self.paleta()
        medio = (a + b) / 2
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


# ------------------------------------------------------ Página para el directo
class Retransmisor:
    """Reenvía a la página del directo (EventSource) lo que dice y hace Luna. Solo lectura: no acepta órdenes."""

    def __init__(self):
        self.oyentes = []
        self.estado = {"CONEXION": "0", "HABLANDO": "0", "ESCUCHANDO": "0", "EMOCION": "NORMAL"}
        self.ultima_frase = ("", 0.0)  # si la página se abre a mitad de una frase, también la ve
        self.cerrojo = threading.Lock()

    def publicar(self, mensaje):
        clave, _, valor = mensaje.partition(":")
        if clave in self.estado:
            self.estado[clave] = valor
        elif clave == "DECIR":
            self.ultima_frase = (mensaje, time.monotonic())
        if clave not in self.estado and clave != "DECIR":
            return  # la página solo necesita el estado y los subtítulos
        with self.cerrojo:
            for oyente in self.oyentes:
                oyente.put(mensaje)

    def suscribir(self):
        cola = queue.Queue(maxsize=200)
        for clave, valor in self.estado.items():
            cola.put(f"{clave}:{valor}")
        frase, cuando = self.ultima_frase
        if frase and time.monotonic() - cuando < OCULTAR_GLOBO_S:
            cola.put("FRASE:" + frase.partition(":")[2])  # ya empezada: la página la muestra entera
        with self.cerrojo:
            self.oyentes.append(cola)
        return cola

    def baja(self, cola):
        with self.cerrojo:
            if cola in self.oyentes:
                self.oyentes.remove(cola)


def servir_pagina(retransmisor):
    """http://127.0.0.1:8090/orbe (solo este PC). Devuelve el servidor o None si el puerto está ocupado."""

    class Manejador(BaseHTTPRequestHandler):
        def log_message(self, *_a):
            pass

        def do_GET(self):
            ruta = self.path.split("?")[0]
            if ruta in ("/", "/orbe"):
                datos = PAGINA_DIRECTO.read_bytes().replace(b"{{NOMBRE}}", NOMBRE.encode("utf-8"))
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                self.wfile.write(datos)
            elif ruta == "/eventos":
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream; charset=utf-8")
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                cola = retransmisor.suscribir()
                try:
                    while True:
                        try:
                            mensaje = cola.get(timeout=15)
                            self.wfile.write(f"data: {json.dumps(mensaje, ensure_ascii=False)}\n\n".encode("utf-8"))
                        except queue.Empty:
                            self.wfile.write(b": sigo aqui\n\n")  # mantiene viva la conexión
                        self.wfile.flush()
                except (OSError, ValueError):
                    pass
                finally:
                    retransmisor.baja(cola)
            else:
                self.send_error(404)

    try:
        servidor = ThreadingHTTPServer(("127.0.0.1", PUERTO_WEB), Manejador)
    except OSError as error:
        print(f"[Orbe] No pude abrir la página del directo en el puerto {PUERTO_WEB}: {error}")
        return None
    servidor.daemon_threads = True
    threading.Thread(target=servidor.serve_forever, daemon=True).start()
    print(f"[Orbe] Página para el directo: http://127.0.0.1:{PUERTO_WEB}/orbe")
    return servidor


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
        self.retransmisor = Retransmisor()
        servir_pagina(self.retransmisor)

        self.raiz = tk.Tk()
        self.raiz.title(f"{NOMBRE} Voice Orb")
        self.raiz.overrideredirect(True)
        self.raiz.attributes("-topmost", True)
        self.raiz.configure(cursor="hand2")
        self.esfera = Esfera()
        self.ventana = VentanaTranslucida(self.raiz)
        self.crear_globo()
        self.crear_menu()
        self.aplicar_tamano()
        if not self.config["en_pantalla"]:
            self.raiz.withdraw()  # solo para el directo: la página sigue funcionando
            print("[Orbe] Oculto en tu pantalla: solo se ve en la página del directo.")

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
        config = {"x": None, "y": None, "tamano": "Mediano", "globo": True, "en_pantalla": True}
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
            # Se conservan las claves que solo usa el panel (por ejemplo "activo").
            try:
                guardado = json.loads(ARCHIVO_CONFIG.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                guardado = {}
            guardado.update(self.config)
            ARCHIVO_CONFIG.write_text(json.dumps(guardado, indent=2, ensure_ascii=False), encoding="utf-8")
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
        anterior = self.lado
        self.config["tamano"] = self.var_tamano.get()
        nuevo = TAMANOS[self.config["tamano"]]
        # Crece o encoge desde el centro.
        self.config["x"] += (anterior - nuevo) // 2
        self.config["y"] += (anterior - nuevo) // 2
        self.aplicar_tamano()
        self.guardar_config()

    def aplicar_tamano(self):
        self.lado = TAMANOS[self.config["tamano"]]
        self.ancho = self.alto = self.lado
        self.globo_dibujado = None
        x0, y0, ancho, alto = area_pantallas()
        x, y = self.config["x"], self.config["y"]
        if x is None:
            x = self.raiz.winfo_screenwidth() - self.lado - 40
            y = self.raiz.winfo_screenheight() - self.lado - 120
        # Si se desconectó un monitor, vuelve a una zona visible.
        self.config["x"] = max(x0, min(x, x0 + ancho - self.lado))
        self.config["y"] = max(y0, min(y, y0 + alto - self.lado))
        self.esfera.redimensionar(self.lado)
        self.ventana.redimensionar(self.lado, self.lado)
        self.colocar()

    def colocar(self):
        self.raiz.geometry(f"{self.lado}x{self.lado}+{self.config['x']}+{self.config['y']}")

    def mantener_encima(self):
        """Minecraft sin bordes puede taparlo al recuperar el foco."""
        if self.config["en_pantalla"]:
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
            self.retransmisor.publicar(mensaje)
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
        if self.config["en_pantalla"]:
            self.ventana.pintar(self.esfera.dibujar(self.estado(), dt), self.config["x"], self.config["y"])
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
        clave = (self.texto, letras, self.esfera.color_borde())
        if clave != self.globo_dibujado:
            self.dibujar_globo(letras, clave[2])
            self.globo_dibujado = clave

    def dibujar_globo(self, letras, borde):
        lienzo = self.lienzo
        lienzo.delete("all")
        ancho_texto = round(max(240, self.lado * 1.4))
        margen, pico = 16, 12
        fuente = ("Segoe UI Semibold", -max(14, round(self.lado * 0.075)))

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
        x = self.config["x"] - w if a_la_izquierda else self.config["x"] + self.lado
        y = max(y0, min(self.config["y"] + (self.lado - h) // 2, y0 + total_alto - h))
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
