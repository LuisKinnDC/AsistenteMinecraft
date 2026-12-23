"""Luna AI - Panel de control.

Configura, arranca y detiene todas las partes de Luna, muestra la conversación en directo
y lo que consume cada parte. Se abre con iniciar_luna.bat o con:  pyw -3.13 panel_luna.py
"""

import json
import math
import os
import queue
import re
import shutil
import sqlite3
import subprocess
import sys
import threading
import time
import tkinter as tk
import tkinter.font as tkfont
import webbrowser
from collections import deque
from pathlib import Path
from tkinter import filedialog, messagebox, ttk

import psutil
from PIL import ImageTk

import skin_luna

# Empaquetado (.exe), el proyecto es la carpeta del .exe; como script, la del archivo.
EMPAQUETADO = getattr(sys, "frozen", False)
RAIZ = Path(sys.executable).resolve().parent if EMPAQUETADO else Path(__file__).resolve().parent
RECURSOS = Path(getattr(sys, "_MEIPASS", RAIZ))
SKIN_GUARDADA = RAIZ / "recursos" / "skin_luna.png"
ICONO = next((p for p in (RECURSOS / "recursos" / "luna.ico", RAIZ / "recursos" / "luna.ico") if p.exists()), None)
CARPETA_FUENTES = next((p for p in (RECURSOS / "recursos" / "fuentes", RAIZ / "recursos" / "fuentes") if p.exists()), None)
CARPETA_BOT = RAIZ / "bot-minecraft"
CARPETA_VOZ = RAIZ / "sentidos-voz"
ARCHIVO_ENV = RAIZ / ".env"
ARCHIVO_ORBE = CARPETA_VOZ / "orb_config.json"
# En el instalador, Node y Python van incluidos aquí; si no existen, se usan los del sistema.
NODE_INCLUIDO = RAIZ / "runtime" / "node" / "node.exe"
PYTHON_INCLUIDO = RAIZ / "runtime" / "python" / "python.exe"
ARCHIVO_DB = CARPETA_BOT / "memoria_luna.db"
URI_BOT = "ws://localhost:8080"
VERSION = "1.1.0"  # crear_instalador.py la lee de aquí
REPOSITORIO = "https://github.com/LuisKinnDC/AsistenteMinecraft"
ARCHIVO_TERCEROS = RAIZ / "LICENCIAS_TERCEROS.txt"
ARCHIVO_TERMINOS = RAIZ / "TERMINOS.txt"
# Donaciones voluntarias: Luna es gratis y completa para todos; donar no desbloquea nada.
DONAR_YAPE_NUMERO = ""  # tu número de Yape, p. ej. "987 654 321"
DONAR_YAPE_NOMBRE = ""  # el nombre que sale en Yape al donar
DONAR_PAYPAL = "https://paypal.me/luiskinndc"
QR_YAPE = next((p for p in (RAIZ / "recursos" / "yape_qr.png", RECURSOS / "recursos" / "yape_qr.png") if p.exists()), None)
AVISO_NO_OFICIAL = ("Proyecto gratuito y no oficial: no tiene relación con Mojang, Microsoft ni TikTok. La voz y la conexión "
                    "con TikTok usan servicios que no son oficiales y pueden dejar de funcionar si cambian.")
SIN_VENTANA = subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0


# ======================================================================= diseño
class C:
    """Colores del tema (los mismos tokens que la plantilla UI.html)."""
    fondo = "#11131A"          # surface
    hundido = "#0C0E15"        # surface-lowest: campos y registros
    tarjeta = "#191B23"        # surface-low
    contenedor = "#1D1F27"     # surface-container
    alto = "#282A31"           # surface-high
    mas_alto = "#33343C"       # surface-highest
    texto = "#E2E2EC"
    tenue = "#AAAAB4"
    contorno = "#5C5E67"
    borde = "#2E3038"
    primario = "#C7BFFF"
    sobre_primario = "#2C0E94"
    primario_cont = "#4330AA"
    sobre_primario_cont = "#E5DEFF"
    secundario = "#7BD0FF"
    secundario_cont = "#004C69"
    sobre_secundario_cont = "#C4E7FF"
    terciario = "#F9BC45"
    exito = "#22C55E"
    sobre_exito = "#052E16"
    exito_cont = "#14532D"
    sobre_exito_cont = "#BBF7D0"
    aviso = "#F59E0B"
    aviso_cont = "#451A03"
    sobre_aviso_cont = "#FDE68A"
    peligro = "#EF4444"
    sobre_peligro = "#1C1C1C"
    peligro_cont = "#7F1D1D"
    sobre_peligro_cont = "#FECACA"


ESTADOS = {"apagado": C.contorno, "arrancando": C.aviso, "esperando": C.aviso, "listo": C.exito, "error": C.peligro}

# Iconos de Material Symbols (la fuente va en recursos/fuentes): nombre -> código.
ICONOS = {
    "bedtime": 0xF159, "play_arrow": 0xE037, "stop": 0xE047, "tune": 0xE429, "visibility": 0xE8F4, "visibility_off": 0xE8F5,
    "delete_sweep": 0xE16C, "send": 0xE163, "redeem": 0xE8F6, "monitoring": 0xF190, "folder_open": 0xE2C8, "public": 0xE80B,
    "save": 0xE161, "info": 0xE88E, "volume_up": 0xE050, "refresh": 0xE5D5, "chat_bubble": 0xE0CB, "psychology": 0xEA4A,
    "summarize": 0xF071, "location_on": 0xF1DB, "construction": 0xEA3C, "bolt": 0xEA0B, "delete": 0xE92E, "mic": 0xE31D,
    "graphic_eq": 0xE1B8, "record_voice_over": 0xE91F, "directions_run": 0xE566, "theater_comedy": 0xEA66,
    "check_box": 0xE9DE, "check_box_outline_blank": 0xE835, "radio_button_checked": 0xE837, "radio_button_unchecked": 0xE836,
    "sentiment_satisfied": 0xE813, "sentiment_very_dissatisfied": 0xE814, "local_fire_department": 0xEF55,
    "favorite": 0xE87E, "cyclone": 0xEBD5, "error": 0xF8B6, "person_add": 0xEA4D, "groups": 0xF233, "link": 0xE250, "open_in_new": 0xE89E,
}
HAY_ICONOS = False
F = {}       # fuentes por papel (titular, cuerpo, mono...): se rellenan al crear la ventana
ESCALA = 1.0  # píxeles de diseño -> píxeles reales (pantallas al 125 %, 150 %...)


def cargar_fuentes():
    """Fuentes de la plantilla, solo para este programa (no se instalan en Windows)."""
    if sys.platform != "win32" or not CARPETA_FUENTES:
        return
    import ctypes
    for ttf in CARPETA_FUENTES.glob("*.ttf"):
        ctypes.windll.gdi32.AddFontResourceExW(str(ttf), 0x10, 0)  # FR_PRIVATE


def preparar_fuentes(raiz):
    global ESCALA, HAY_ICONOS
    ESCALA = raiz.winfo_fpixels("1i") / 96
    familias = set(tkfont.families(raiz))

    def familia(*opciones):
        return next((o for o in opciones if o in familias), opciones[-1])

    titular = familia("Red Hat Text SemiBold", "Segoe UI Semibold")
    cuerpo = familia("Instrument Sans", "Segoe UI")
    fuerte = familia("Instrument Sans SemiBold", "Segoe UI Semibold")
    mono = familia("Source Code Pro", "Consolas")
    mono_medio = familia("Source Code Pro Medium", "Consolas")
    iconos = "Material Symbols Outlined"
    HAY_ICONOS = iconos in familias
    F.update(titular_lg=(titular, 16), titular=(titular, 12), titulo=(titular, 10), cuerpo=(cuerpo, 10), cuerpo_sm=(cuerpo, 9),
             etiqueta=(fuerte, 10), etiqueta_sm=(fuerte, 9), mono=(mono_medio, 10), mono_sm=(mono, 9), mono_kpi=(mono_medio, 13),
             ico_sm=(iconos, 12), ico=(iconos, 13), ico_lg=(iconos, 16), ico_xl=(iconos, 20))


def px(n):
    return max(1, round(n * ESCALA))


def ic(nombre):
    return chr(ICONOS[nombre]) if HAY_ICONOS and nombre in ICONOS else ""


def mezclar(a, b, t):
    """Color entre a y b (t = 0 -> a, t = 1 -> b)."""
    ca = [int(a[i:i + 2], 16) for i in (1, 3, 5)]
    cb = [int(b[i:i + 2], 16) for i in (1, 3, 5)]
    return "#" + "".join(f"{round(x + (y - x) * t):02x}" for x, y in zip(ca, cb))


def redondeado(lienzo, x1, y1, x2, y2, r, **opciones):
    r = max(0, min(r, (x2 - x1) / 2, (y2 - y1) / 2))
    puntos = [x1 + r, y1, x2 - r, y1, x2, y1, x2, y1 + r, x2, y2 - r, x2, y2, x2 - r, y2, x1 + r, y2, x1, y2, x1, y2 - r, x1, y1 + r, x1, y1]
    return lienzo.create_polygon(puntos, smooth=True, **opciones)


def al_pulsar(widget, funcion):
    """Clic en un widget y en todo lo que tiene dentro."""
    widget.bind("<Button-1>", funcion)
    for hijo in widget.winfo_children():
        al_pulsar(hijo, funcion)


# --------------------------------------------------------------- componentes
class Caja(tk.Frame):
    """Tarjeta con esquinas redondeadas y borde. El contenido va en .cuerpo.

    El dibujo redondeado es un lienzo puesto DETRÁS del contenido (place): así la tarjeta mide lo que su contenido
    y crece o encoge con él, sin depender del lienzo.
    """

    def __init__(self, padre, fondo=C.tarjeta, borde=C.borde, radio=12, relleno=16, expandir=False):
        super().__init__(padre, bg=padre.cget("bg"))
        self.fondo_caja, self.borde, self.radio = fondo, borde, px(radio)
        self.lienzo = tk.Canvas(self, bg=padre.cget("bg"), highlightthickness=0, bd=0)
        self.lienzo.place(x=0, y=0, relwidth=1, relheight=1)
        self.cuerpo = tk.Frame(self, bg=fondo)
        self.cuerpo.pack(fill="both", expand=True, padx=px(relleno), pady=px(relleno))
        self.tk.call("lower", self.lienzo._w)  # detrás del contenido
        self.lienzo.bind("<Configure>", self._dibujar)

    def _dibujar(self, _e=None):
        ancho, alto = self.lienzo.winfo_width(), self.lienzo.winfo_height()
        self.lienzo.delete("all")
        redondeado(self.lienzo, 0, 0, ancho - 1, alto - 1, self.radio, fill=self.fondo_caja, outline=self.borde or self.fondo_caja)

    def colores(self, fondo=None, borde=None):
        if fondo:
            self.fondo_caja = fondo
            pintar_fondo(self.cuerpo, fondo)
        if borde:
            self.borde = borde
        self._dibujar()


def pintar_fondo(widget, color):
    """Cambia el fondo de un marco y de lo que tiene dentro (para tarjetas seleccionables)."""
    try:
        widget.configure(bg=color)
    except tk.TclError:
        pass
    for hijo in widget.winfo_children():
        if not isinstance(hijo, (tk.Entry, tk.Text)):
            pintar_fondo(hijo, color)


class Boton(tk.Canvas):
    """Botón redondeado con icono opcional, como los de la plantilla."""

    def __init__(self, padre, texto="", icono=None, variante="secundario", comando=None, color_icono=None, pequeno=False, lleno=False):
        super().__init__(padre, bg=padre.cget("bg"), highlightthickness=0, bd=0, cursor="hand2", takefocus=0)
        self.texto, self.icono, self.variante, self.comando = texto, icono, variante, comando
        self.color_icono, self.pequeno, self.lleno = color_icono, pequeno, lleno
        self.activo, self.encima = True, False
        self.bind("<Enter>", lambda _e: self._sobre(True))
        self.bind("<Leave>", lambda _e: self._sobre(False))
        self.bind("<ButtonRelease-1>", self._soltar)
        self.bind("<Configure>", lambda _e: self._dibujar())
        self._medir()

    def _fuentes(self):
        etiqueta = F["etiqueta_sm"] if self.variante.startswith("filtro") else F["etiqueta"]
        return etiqueta, F["ico_sm"] if self.pequeno else F["ico"]

    def _medir(self):
        fuente, fuente_ico = self._fuentes()
        f, fi = tkfont.Font(font=fuente), tkfont.Font(font=fuente_ico)
        self.ancho_txt = f.measure(self.texto) if self.texto else 0
        self.ancho_ico = fi.measure(ic(self.icono)) if self.icono and ic(self.icono) else 0
        self.hueco = px(6) if self.ancho_txt and self.ancho_ico else 0
        if not self.texto:
            lado = px(34)
            self.configure(width=lado, height=lado)
            return
        relleno_x, relleno_y = (px(12), px(4)) if self.pequeno else (px(16), px(8))
        alto = max(f.metrics("linespace"), fi.metrics("linespace") if self.ancho_ico else 0) + 2 * relleno_y
        self.configure(width=1 if self.lleno else self.ancho_txt + self.ancho_ico + self.hueco + 2 * relleno_x, height=alto)

    def _colores(self):
        bg = self.cget("bg")
        v = self.variante
        tabla = {
            "primario": (C.primario, C.sobre_primario, None, mezclar(C.primario, bg, 0.12)),
            "exito": (C.exito, C.sobre_exito, None, mezclar(C.exito, bg, 0.12)),
            "peligro": (C.peligro, C.sobre_peligro, None, mezclar(C.peligro, bg, 0.12)),
            "secundario": (C.alto, C.texto, C.borde, C.mas_alto),
            "pestana": (bg, C.tenue, None, C.contenedor),
            "pestana_activa": (C.alto, C.primario, None, C.alto),
            "filtro": (C.contenedor, C.tenue, None, C.alto),
            "filtro_activo": (C.alto, C.primario, None, C.alto),
        }
        fondo, texto, borde, fondo_encima = tabla.get(v, tabla["secundario"])
        if self.encima and self.activo:
            fondo = fondo_encima
            if v in ("pestana", "filtro"):
                texto = C.texto
        if not self.activo:
            fondo, texto = mezclar(fondo, bg, 0.6), mezclar(texto, bg, 0.6)
            borde = borde and mezclar(borde, bg, 0.5)
        return fondo, texto, borde

    def _dibujar(self):
        self.delete("all")
        ancho, alto = max(self.winfo_width(), int(self.cget("width"))), max(self.winfo_height(), int(self.cget("height")))
        if self.lleno:
            ancho = self.winfo_width()
        fondo, texto, borde = self._colores()
        redondeado(self, 0, 0, ancho - 1, alto - 1, px(8), fill=fondo, outline=borde or fondo)
        fuente, fuente_ico = self._fuentes()
        x = (ancho - (self.ancho_ico + self.hueco + self.ancho_txt)) / 2
        if self.ancho_ico:
            color = self.color_icono if (self.color_icono and self.activo) else texto
            self.create_text(x, alto / 2, text=ic(self.icono), font=fuente_ico, fill=color, anchor="w")
            x += self.ancho_ico + self.hueco
        if self.texto:
            self.create_text(x, alto / 2, text=self.texto, font=fuente, fill=texto, anchor="w")

    def _sobre(self, encima):
        self.encima = encima
        self._dibujar()

    def _soltar(self, _e):
        if self.activo and self.encima and self.comando:
            self.comando()

    def estado(self, activo):
        self.activo = activo
        self.configure(cursor="hand2" if activo else "arrow")
        self._dibujar()

    def poner(self, texto=None, icono=None, variante=None):
        if texto is not None:
            self.texto = texto
        if icono is not None:
            self.icono = icono
        if variante is not None:
            self.variante = variante
        self._medir()
        self._dibujar()


class Pildora(tk.Canvas):
    """Insignia (redonda) o chip (esquinas suaves) con un punto de color opcional."""

    def __init__(self, padre, texto, punto=None, fondo=C.alto, color=C.tenue, borde=C.borde, mono=False, redonda=True):
        super().__init__(padre, bg=padre.cget("bg"), highlightthickness=0, bd=0, width=1, height=1)
        self.mono, self.redonda = mono, redonda
        self.poner(texto, punto, fondo, color, borde)

    def poner(self, texto=None, punto=None, fondo=None, color=None, borde=None):
        if texto is not None:
            self.texto = texto
        self.punto = punto if punto is not None else getattr(self, "punto", None)
        self.fondo_p = fondo or getattr(self, "fondo_p", C.alto)
        self.color = color or getattr(self, "color", C.tenue)
        self.borde_p = borde if borde is not None else getattr(self, "borde_p", None)
        fuente = F["mono_sm"] if self.mono else F["etiqueta_sm"]
        f = tkfont.Font(font=fuente)
        relleno, alto = px(8), f.metrics("linespace") + px(8)
        ancho_punto = px(12) if self.punto else 0
        ancho = f.measure(self.texto) + 2 * relleno + ancho_punto
        self.configure(width=ancho, height=alto)
        self.delete("all")
        redondeado(self, 0, 0, ancho - 1, alto - 1, alto / 2 if self.redonda else px(6), fill=self.fondo_p, outline=self.borde_p or self.fondo_p)
        x = relleno
        if self.punto:
            r = px(3.5)
            self.create_oval(x, alto / 2 - r, x + 2 * r, alto / 2 + r, fill=self.punto, outline="")
            x += ancho_punto
        self.create_text(x, alto / 2, text=self.texto, font=fuente, fill=self.color, anchor="w")


class Marca(tk.Frame):
    """Casilla (variable booleana) o botón de opción (si se da `valor`)."""

    def __init__(self, padre, texto, variable, valor=None, comando=None, fuente="cuerpo"):
        bg = padre.cget("bg")
        super().__init__(padre, bg=bg, cursor="hand2")
        self.var, self.valor, self.comando, self.activo = variable, valor, comando, True
        self.ico = tk.Label(self, bg=bg, font=F["ico"], bd=0, padx=0, pady=0)
        self.ico.pack(side="left", padx=(0, px(6)))
        self.lbl = tk.Label(self, text=texto, bg=bg, fg=C.texto, font=F[fuente], bd=0, padx=0)
        self.lbl.pack(side="left")
        al_pulsar(self, self._pulsar)
        self.traza = variable.trace_add("write", lambda *_: self._pintar())
        self._pintar()

    def _marcado(self):
        return self.var.get() == self.valor if self.valor is not None else bool(self.var.get())

    def _pintar(self):
        if not self.winfo_exists():
            return
        marcado = self._marcado()
        if self.valor is not None:
            simbolo = ic("radio_button_checked" if marcado else "radio_button_unchecked") or ("◉" if marcado else "○")
        else:
            simbolo = ic("check_box" if marcado else "check_box_outline_blank") or ("☑" if marcado else "☐")
        color = (C.primario if marcado else C.contorno) if self.activo else mezclar(C.contorno, self.cget("bg"), 0.4)
        self.ico.configure(text=simbolo, fg=color)
        self.lbl.configure(fg=C.texto if self.activo else C.contorno)

    def _pulsar(self, _e=None):
        if not self.activo:
            return
        self.var.set(self.valor if self.valor is not None else not self.var.get())
        if self.comando:
            self.comando()

    def estado(self, activo):
        self.activo = activo
        self._pintar()


class Entrada(tk.Frame):
    """Campo de texto hundido con borde que se ilumina al escribir. Con `oculto`, lleva botón de ojo."""

    def __init__(self, padre, variable, mono=False, oculto=False, ancho=None, justificar="left"):
        bg = padre.cget("bg")
        super().__init__(padre, bg=bg)
        self.marco = tk.Frame(self, bg=C.hundido, highlightthickness=1, highlightbackground=C.borde, highlightcolor=C.borde)
        self.marco.pack(side="left", fill="x", expand=ancho is None)
        self.e = tk.Entry(self.marco, textvariable=variable, bg=C.hundido, fg=C.texto, insertbackground=C.texto, relief="flat", bd=0,
                          font=F["mono"] if mono else F["cuerpo"], show="•" if oculto else "", width=ancho or 4, justify=justificar,
                          disabledbackground=C.tarjeta, disabledforeground=C.contorno, highlightthickness=0,
                          selectbackground=C.primario_cont, selectforeground=C.texto)
        self.e.pack(fill="x", padx=px(10), pady=px(7))
        self.e.bind("<FocusIn>", lambda _e: self.marco.configure(highlightbackground=C.primario, highlightcolor=C.primario))
        self.e.bind("<FocusOut>", lambda _e: self.marco.configure(highlightbackground=C.borde, highlightcolor=C.borde))
        if oculto:
            self.ojo = Boton(self, icono="visibility", comando=self.alternar)
            self.ojo.pack(side="left", padx=(px(4), 0))

    def alternar(self):
        oculto = self.e.cget("show") != ""
        self.e.configure(show="" if oculto else "•")
        self.ojo.poner(icono="visibility_off" if oculto else "visibility")

    def estado(self, activo):
        self.e.configure(state="normal" if activo else "disabled")
        self.marco.configure(bg=C.hundido if activo else C.tarjeta)


class Barra(tk.Canvas):
    """Barra de progreso fina y redondeada."""

    def __init__(self, padre, alto=6, color=C.primario, fondo=C.hundido):
        super().__init__(padre, bg=padre.cget("bg"), highlightthickness=0, bd=0, height=px(alto), width=1)
        self.color, self.fondo_b, self.pct = color, fondo, 0
        self.bind("<Configure>", lambda _e: self._dibujar())

    def valor(self, pct):
        self.pct = max(0.0, min(100.0, pct))
        self._dibujar()

    def _dibujar(self):
        self.delete("all")
        ancho, alto = self.winfo_width(), self.winfo_height()
        redondeado(self, 0, 0, ancho - 1, alto - 1, alto / 2, fill=self.fondo_b, outline=self.fondo_b)
        if self.pct > 0:
            redondeado(self, 0, 0, max(alto, (ancho - 1) * self.pct / 100), alto - 1, alto / 2, fill=self.color, outline=self.color)


class Deslizador(tk.Canvas):
    """Control deslizante de enteros (intensidad 1-10)."""

    def __init__(self, padre, variable, minimo=1, maximo=10, al_soltar=None, al_mover=None):
        super().__init__(padre, bg=padre.cget("bg"), highlightthickness=0, bd=0, height=px(26), width=1, cursor="hand2")
        self.var, self.minimo, self.maximo, self.al_soltar, self.al_mover = variable, minimo, maximo, al_soltar, al_mover
        self.bind("<Configure>", lambda _e: self._dibujar())
        self.bind("<Button-1>", self._mover)
        self.bind("<B1-Motion>", self._mover)
        self.bind("<ButtonRelease-1>", lambda _e: self.al_soltar and self.al_soltar())

    def _x(self, valor):
        margen = px(10)
        return margen + (self.winfo_width() - 2 * margen) * (valor - self.minimo) / (self.maximo - self.minimo)

    def _mover(self, evento):
        margen = px(10)
        t = (evento.x - margen) / max(1, self.winfo_width() - 2 * margen)
        valor = round(self.minimo + max(0, min(1, t)) * (self.maximo - self.minimo))
        if valor != self.var.get():
            self.var.set(valor)
            self._dibujar()
            if self.al_mover:
                self.al_mover()

    def _dibujar(self):
        self.delete("all")
        alto = self.winfo_height()
        y, grosor = alto / 2, px(6)
        x0, x1, xv = self._x(self.minimo), self._x(self.maximo), self._x(self.var.get())
        redondeado(self, x0, y - grosor / 2, x1, y + grosor / 2, grosor / 2, fill=C.hundido, outline=C.borde)
        redondeado(self, x0, y - grosor / 2, max(x0 + grosor, xv), y + grosor / 2, grosor / 2, fill=C.primario, outline=C.primario)
        for valor in range(self.minimo, self.maximo + 1):
            xt = self._x(valor)
            self.create_line(xt, y + px(8), xt, y + px(11), fill=C.contorno)
        r = px(8)
        self.create_oval(xv - r, y - r, xv + r, y + r, fill=C.primario, outline=C.sobre_primario, width=2)


class Desplazable(tk.Frame):
    """Columna que se desplaza con la rueda del ratón cuando no cabe (sin barra visible, como la plantilla)."""

    def __init__(self, padre, bg=C.fondo):
        super().__init__(padre, bg=bg)
        self.lienzo = tk.Canvas(self, bg=bg, highlightthickness=0, bd=0, width=1, height=1)
        self.lienzo.pack(fill="both", expand=True)
        self.cuerpo = tk.Frame(self.lienzo, bg=bg)
        self.ventana = self.lienzo.create_window(0, 0, window=self.cuerpo, anchor="nw")
        self.cuerpo.bind("<Configure>", lambda _e: self.lienzo.configure(scrollregion=self.lienzo.bbox("all")))
        self.lienzo.bind("<Configure>", lambda e: self.lienzo.itemconfigure(self.ventana, width=e.width))
        self.bind_all("<MouseWheel>", self._rueda, add="+")

    def _rueda(self, evento):
        widget = evento.widget
        if not isinstance(widget, tk.Misc) or isinstance(widget, (tk.Text, tk.Listbox)):
            return
        try:
            dentro = str(widget).startswith(str(self.lienzo))
        except tk.TclError:
            return
        if dentro and self.cuerpo.winfo_height() > self.lienzo.winfo_height():
            self.lienzo.yview_scroll(int(-evento.delta / 120), "units")


class Registro:
    """Consola hundida con filas: hora · ETIQUETA · mensaje, y filtro por categoría."""

    def __init__(self, padre, vacio=""):
        self.caja = Caja(padre, fondo=C.hundido, radio=8, relleno=12, expandir=True)
        cuerpo = self.caja.cuerpo
        self.texto = tk.Text(cuerpo, bg=C.hundido, fg=C.tenue, relief="flat", bd=0, highlightthickness=0, wrap="word",
                             font=F["mono_sm"], state="disabled", cursor="arrow", spacing1=px(3), spacing3=px(5),
                             selectbackground=C.primario_cont, selectforeground=C.texto, padx=0, pady=0)
        barra = ttk.Scrollbar(cuerpo, orient="vertical", command=self.texto.yview, style="Luna.Vertical.TScrollbar")
        self.texto.configure(yscrollcommand=barra.set)
        barra.pack(side="right", fill="y")
        self.texto.pack(side="left", fill="both", expand=True)
        self.texto.tag_configure("hora", foreground=C.tenue)
        self.texto.tag_configure("msg", foreground=C.texto, lmargin2=px(150))
        self.texto.tag_configure("msg_tenue", foreground=C.tenue, lmargin2=px(150))
        self.texto.tag_configure("msg_error", foreground=C.sobre_peligro_cont, lmargin2=px(150))
        self.texto.tag_configure("vacio", foreground=C.contorno, font=F["cuerpo_sm"])
        self.entradas = deque(maxlen=1500)
        self.filtro = None
        self.vacio = vacio
        self._repintar()

    def agregar(self, etiqueta, mensaje, color=C.secundario, categoria=None, tenue=False, error=False):
        entrada = (time.strftime("%H:%M:%S"), etiqueta.upper()[:12], mensaje, color, categoria, tenue, error)
        self.entradas.append(entrada)
        if self.filtro is None or self.filtro == categoria or (self.filtro == "error" and error):
            if len(self.entradas) == 1:
                self._repintar()
            else:
                self._pintar(entrada)

    def _pintar(self, entrada):
        hora, etiqueta, mensaje, color, _cat, tenue, error = entrada
        t = self.texto
        abajo = t.yview()[1] > 0.98
        t.configure(state="normal")
        estilo = f"tag_{color}{'_e' if error else ''}"
        if estilo not in t.tag_names():
            t.tag_configure(estilo, background=C.peligro_cont if error else C.alto, foreground=C.sobre_peligro_cont if error else color)
        t.insert("end", f"{hora}  ", "hora", f" {etiqueta} ", estilo, "  ", (), f"{mensaje}\n",
                 "msg_error" if error else ("msg_tenue" if tenue else "msg"))
        if int(t.index("end-1c").split(".")[0]) > 2500:
            t.delete("1.0", "400.0")
        t.configure(state="disabled")
        if abajo:
            t.see("end")

    def _repintar(self):
        t = self.texto
        t.configure(state="normal")
        t.delete("1.0", "end")
        t.configure(state="disabled")
        visibles = [e for e in self.entradas if self.filtro is None or e[4] == self.filtro or (self.filtro == "error" and e[6])]
        if not visibles and self.vacio:
            t.configure(state="normal")
            t.insert("end", self.vacio, "vacio")
            t.configure(state="disabled")
        for entrada in visibles:
            self._pintar(entrada)

    def filtrar(self, categoria):
        self.filtro = categoria
        self._repintar()

    def vaciar(self):
        self.entradas.clear()
        self._repintar()


# ======================================================================= .env
# Versiones que Luna puede usar: las de mineflayer desde la 1.13 (antes, los bloques tenían otros nombres).
VERSIONES = ["Automática", "26.1", "1.21.11", "1.21.9", "1.21.8", "1.21.6", "1.21.5", "1.21.4", "1.21.3", "1.21.1",
             "1.20.6", "1.20.4", "1.20.2", "1.20.1", "1.19.4", "1.19.3", "1.19.2", "1.19", "1.18.2", "1.17.1", "1.16.5",
             "1.15.2", "1.14.4", "1.13.2"]
CUENTAS = {"offline": "Sin cuenta (servidor no premium)", "microsoft": "Cuenta Microsoft (servidor premium)"}
MODOS_CHAT = {"publico": "Escribe en el chat de todos", "susurro": "Solo me escribe a mí (/msg)", "silencio": "No escribe (solo voz y orbe)"}
POSICIONES_ORBE = ["Donde la dejé (arrastrándola)", "Esquina inferior derecha", "Esquina inferior izquierda",
                   "Esquina superior derecha", "Esquina superior izquierda"]
TAMANOS_ORBE = {"Pequeño": 140, "Mediano": 200, "Grande": 280}  # lado de la esfera, los mismos que voice_orb.py
ORBE_ANCHO, ORBE_ALTO = 1.7, 1.5  # la ventana del orbe mide lado x 1.7 de ancho y lado x 1.5 de alto (esfera + subtítulos)
FONDOS_ORBE = {"transparente": "Transparente", "oscuro": "Oscuro (si tu programa no captura el transparente)",
               "verde": "Verde (para quitarlo con chroma key)"}

# Voces en español de edge-tts (gratis, sin clave).
VOCES = {
    "chica": [("es-MX-DaliaNeural", "Dalia · México (la voz de Luna)"), ("es-AR-ElenaNeural", "Elena · Argentina"),
              ("es-CO-SalomeNeural", "Salomé · Colombia"), ("es-ES-ElviraNeural", "Elvira · España"),
              ("es-PE-CamilaNeural", "Camila · Perú"), ("es-CL-CatalinaNeural", "Catalina · Chile"),
              ("es-US-PalomaNeural", "Paloma · EE. UU.")],
    "chico": [("es-MX-JorgeNeural", "Jorge · México"), ("es-AR-TomasNeural", "Tomás · Argentina"),
              ("es-CO-GonzaloNeural", "Gonzalo · Colombia"), ("es-ES-AlvaroNeural", "Álvaro · España"),
              ("es-PE-AlexNeural", "Alex · Perú"), ("es-CL-LorenzoNeural", "Lorenzo · Chile"),
              ("es-US-AlonsoNeural", "Alonso · EE. UU.")],
}
# Nombre y género del asistente: se leen del .env al abrir el panel (ver cargar_asistente).
NOMBRE = "Luna"
ES_CHICO = False


def g(femenino, masculino):
    """Elige la palabra según el género del asistente: g("detenida", "detenido")."""
    return masculino if ES_CHICO else femenino


def personalidades():
    """(clave, nombre, icono, descripción). Mismas claves que PERSONALIDADES en bot.js."""
    return [
        ("natural", "Natural", "sentiment_satisfied", "Alegre y con cariño: buena compañía, como siempre."),
        ("toxica", g("Tóxica / Criticona", "Tóxico / Criticón"), "local_fire_department",
         "Tryhard que critica cómo juegas, se burla si mueres y presume, pero obedece."),
        ("renegona", g("Renegona / Resentida", "Renegón / Resentido"), "sentiment_very_dissatisfied",
         f"Siempre {g('cansada', 'cansado')}: suspira, reclama y te guarda rencor, pero obedece de mala gana."),
        ("sarcastica", g("Sarcástica / Ácida", "Sarcástico / Ácido"), "theater_comedy",
         "Ironía fina y humor negro; aplaude tus errores y trata al chat como un circo."),
        ("tierna", g("Tierna / Tsundere", "Tierno / Tsundere"), "favorite",
         f"Se preocupa por ti y celebra todo, pero se pone {g('celosa', 'celoso')} si le haces más caso al chat."),
        ("caotica", g("Caótica / Impredecible", "Caótico / Impredecible"), "cyclone",
         "Exagera todo como una película: pánico por un zombi, o pelear al dragón a puños."),
    ]


COMENTARIOS = {"ia": "Con IA a veces", "frases": "Solo frases (sin IA)", "no": "Apagados"}
ESPERAS_TIKTOK = ["5 s", "10 s", "15 s", "20 s", "30 s", "45 s", "60 s"]
ACENTOS = {"peru": "Perú", "mexico": "México", "argentina": "Argentina", "colombia": "Colombia", "chile": "Chile",
           "espana": "España", "neutro": "Latino neutro"}


def nivel_intensidad(n):
    return "suave" if n <= 3 else "marcada" if n <= 7 else "sin filtro (sin groserías fuertes)"


def nick_de(texto):
    """Nick válido de Minecraft (3-16 letras, números o _) a partir del nombre."""
    import unicodedata
    base = re.sub(r"[^A-Za-z0-9_]", "", unicodedata.normalize("NFD", texto).encode("ascii", "ignore").decode())[:16]
    return base if len(base) >= 3 else (base + "_AI")[:16]


def cargar_asistente():
    global NOMBRE, ES_CHICO
    env = leer_env()
    NOMBRE = env.get("ASISTENTE_NOMBRE", "").strip() or "Luna"
    ES_CHICO = env.get("ASISTENTE_GENERO", "").lower() == "chico"


def voz_por_defecto(genero):
    return VOCES[genero][0][0]


def leer_env():
    datos = {}
    if ARCHIVO_ENV.exists():
        for linea in ARCHIVO_ENV.read_text(encoding="utf-8").splitlines():
            m = re.match(r"^\s*([A-Z0-9_]+)\s*=\s*(.*)$", linea)
            if m:
                datos[m.group(1)] = m.group(2).strip()
    return datos


def guardar_env(cambios):
    """Actualiza solo las claves indicadas y respeta comentarios y el resto del archivo."""
    lineas = ARCHIVO_ENV.read_text(encoding="utf-8").splitlines() if ARCHIVO_ENV.exists() else []
    pendientes = dict(cambios)
    for i, linea in enumerate(lineas):
        m = re.match(r"^\s*([A-Z0-9_]+)\s*=", linea)
        if m and m.group(1) in pendientes:
            lineas[i] = f"{m.group(1)}={pendientes.pop(m.group(1))}"
    lineas += [f"{k}={v}" for k, v in pendientes.items()]
    ARCHIVO_ENV.write_text("\n".join(lineas) + "\n", encoding="utf-8")


# ------------------------------------------------------- memoria de Luna
PROPOSITO_POR_DEFECTO = ("Ser una compañía que juega Minecraft con su creador y lo acompaña en sus directos de TikTok, "
                         "charlando con él y con el público, ayudando en el juego y haciendo la partida más divertida.")
TABLAS_BORRABLES = ["charla", "bitacora", "hechos", "resumenes", "lugares", "estaciones", "avistamientos", "recuerdos"]


def abrir_db():
    con = sqlite3.connect(ARCHIVO_DB, timeout=5)
    con.execute("CREATE TABLE IF NOT EXISTS identidad (clave TEXT PRIMARY KEY, valor TEXT)")
    return con


def leer_identidad():
    env = leer_env()
    datos = {"nombre": NOMBRE, "creador": env.get("MC_JUGADOR", ""),
             "fecha_creacion": time.strftime("%Y-%m-%d"), "proposito": PROPOSITO_POR_DEFECTO}
    if ARCHIVO_DB.exists():
        with abrir_db() as con:
            datos.update(dict(con.execute("SELECT clave, valor FROM identidad").fetchall()))
    return datos


def guardar_identidad(datos):
    with abrir_db() as con:
        con.executemany("INSERT OR REPLACE INTO identidad (clave, valor) VALUES (?, ?)", list(datos.items()))


def contar_recuerdos():
    if not ARCHIVO_DB.exists():
        return {}
    with abrir_db() as con:
        existentes = {f[0] for f in con.execute("SELECT name FROM sqlite_master")}
        return {t: con.execute(f"SELECT COUNT(*) FROM {t}").fetchone()[0] for t in TABLAS_BORRABLES if t in existentes}


def borrar_memoria_db():
    """Borra todo lo aprendido y deja solo la identidad (se usa con Luna apagada)."""
    if ARCHIVO_DB.exists():
        with abrir_db() as con:
            existentes = {f[0] for f in con.execute("SELECT name FROM sqlite_master")}
            for t in TABLAS_BORRABLES:
                if t in existentes:
                    con.execute(f"DELETE FROM {t}")
    # La copia de la memoria antigua (JSON) también es memoria: se borra.
    for viejo in CARPETA_BOT.glob("memoria_luna.json*"):
        viejo.unlink(missing_ok=True)


# --------------------------------------------------------------- procesos
_python = None


def python_consola():
    """python.exe del sistema (no pythonw) para la voz, el orbe y TikTok: es el que tiene Whisper y el resto."""
    global _python
    if _python:
        return _python
    if PYTHON_INCLUIDO.exists():
        _python = str(PYTHON_INCLUIDO)
        return _python
    if not EMPAQUETADO:
        actual = Path(sys.executable)
        candidato = actual.with_name("python.exe")
        _python = str(candidato if candidato.exists() else actual)
        return _python
    # Dentro del .exe, sys.executable es el propio .exe: se busca el Python 3.13 instalado.
    for orden in (["py", "-3.13"], ["py", "-3"], ["python"]):
        try:
            salida = subprocess.run(orden + ["-c", "import sys; print(sys.executable)"], capture_output=True, text=True,
                                    timeout=10, creationflags=SIN_VENTANA)
        except (OSError, subprocess.TimeoutExpired):
            continue
        ruta = salida.stdout.strip()
        if salida.returncode == 0 and ruta and Path(ruta).exists():
            _python = ruta
            return _python
    return "python"


def arbol(proceso):
    try:
        return [proceso] + proceso.children(recursive=True)
    except psutil.Error:
        return []


def matar_arbol(pid):
    try:
        padre = psutil.Process(pid)
    except psutil.Error:
        return
    for p in reversed(arbol(padre)):
        try:
            p.kill()
        except psutil.Error:
            pass


def procesos_sueltos():
    """Partes de Luna abiertas fuera del panel (por ejemplo, con el .bat antiguo)."""
    sueltos = []
    for p in psutil.process_iter(["pid", "name", "cmdline", "cwd"]):
        try:
            linea = " ".join(p.info["cmdline"] or [])
        except psutil.Error:
            continue
        if re.search(r"(sentidos|voice_orb|tiktok_luna)\.py", linea) or (
            "bot.js" in linea and "node" in (p.info["name"] or "").lower()
        ):
            sueltos.append(p)
    return sueltos


class Componente:
    def __init__(self, clave, nombre):
        self.clave = clave
        self.nombre = nombre
        self.proceso = None
        self.estado = "apagado"
        self.detalle = ""

    @property
    def vivo(self):
        return self.proceso is not None and self.proceso.poll() is None


# Cómo se clasifica cada línea del cerebro en la pestaña "Cerebro" (filtros) y de qué color va su etiqueta.
RAZONAMIENTO = {"IA", "Agente", "Plan", "Personalidad", "Cerebro", "Luna"}
PERCEPCION = {"Minecraft", "Jugador", "TikTok", "Evento", "WS", "Memoria", "Cuenta", "Montura"}
PATRON_ERROR = re.compile(r"error|fall[oó]|no pude|no se pudo|exception|traceback|econn|\bwarn", re.I)
NOMBRES_IA = {"groq": "Groq 20b", "groq_2": "Groq 20b · clave 2", "groq120": "Groq 120b", "groq120_2": "Groq 120b · clave 2",
              "qwen": "Qwen", "qwen_2": "Qwen · clave 2",
              "gemini": "Gemini", "gemini_2": "Gemini · clave 2", "gemma": "Gemma", "gemma_2": "Gemma · clave 2"}


def color_etiqueta(etiqueta):
    if etiqueta in ("IA", "Plan", "Agente", "Tú", "Oído"):
        return C.secundario
    if etiqueta in ("Luna", "Personalidad", "Memoria", "Orbe", "Voz"):
        return C.primario
    if etiqueta in ("Jugador", "TikTok", "Evento", "Cuenta"):
        return C.terciario
    return C.tenue


# ======================================================================= panel
class Panel:
    def __init__(self):
        cargar_fuentes()
        self.raiz = tk.Tk()
        preparar_fuentes(self.raiz)
        self.raiz.title("Luna AI - Panel de control")
        pantalla_x, pantalla_y = self.raiz.winfo_screenwidth(), self.raiz.winfo_screenheight()
        self.raiz.geometry(f"{min(px(1400), pantalla_x - 40)}x{min(px(900), pantalla_y - 90)}")
        self.raiz.minsize(min(px(1180), pantalla_x - 40), min(px(680), pantalla_y - 90))
        self.raiz.configure(bg=C.fondo)
        if ICONO:
            try:
                self.raiz.iconbitmap(default=str(ICONO))
            except tk.TclError:
                pass
        self.cola = queue.Queue()
        self.componentes = {
            "cerebro": Componente("cerebro", "Cerebro"),
            "voz": Componente("voz", "Voz y micrófono"),
            "orbe": Componente("orbe", "Orbe en pantalla"),
            "tiktok": Componente("tiktok", "TikTok Live"),
        }
        self.cerrando = False
        self.reiniciar_panel = False  # tras cambiar el nombre: se vuelve a abrir solo
        self.deteniendo = False
        self.mostrar_acciones = tk.BooleanVar(value=True)
        self.latencias = deque(maxlen=20)
        self.peticiones = deque()
        self.contadores = {"acciones": 0, "comentarios": 0, "regalos": 0, "oidas": 0, "dichas": 0}
        self.estilos()
        cargar_asistente()
        if self.necesita_bienvenida():
            self.bienvenida()
        self.raiz.title(f"{NOMBRE} - Panel de control")
        self.construir()
        self.cargar_config()
        self.raiz.protocol("WM_DELETE_WINDOW", self.al_cerrar)
        threading.Thread(target=self.hilo_estadisticas, daemon=True).start()
        self.raiz.after(100, self.procesar_cola)

    # -------------------------------------------------------------- aspecto
    def estilos(self):
        e = ttk.Style(self.raiz)
        e.theme_use("clam")
        e.configure(".", background=C.fondo, foreground=C.texto, font=F["cuerpo"])
        e.configure("Luna.TCombobox", fieldbackground=C.hundido, background=C.hundido, foreground=C.texto, arrowcolor=C.tenue,
                    bordercolor=C.borde, lightcolor=C.hundido, darkcolor=C.hundido, insertcolor=C.texto,
                    padding=(px(8), px(6)), arrowsize=px(14))
        e.map("Luna.TCombobox",
              fieldbackground=[("disabled", C.tarjeta), ("readonly", C.hundido)],
              background=[("disabled", C.tarjeta), ("active", C.hundido)],
              foreground=[("disabled", C.contorno), ("readonly", C.texto)],
              bordercolor=[("focus", C.primario)],
              selectbackground=[("readonly", C.hundido)], selectforeground=[("readonly", C.texto)],
              arrowcolor=[("disabled", C.contorno)])
        self.raiz.option_add("*TCombobox*Listbox.background", C.contenedor)
        self.raiz.option_add("*TCombobox*Listbox.foreground", C.texto)
        self.raiz.option_add("*TCombobox*Listbox.selectBackground", C.primario_cont)
        self.raiz.option_add("*TCombobox*Listbox.selectForeground", C.texto)
        self.raiz.option_add("*TCombobox*Listbox.font", F["cuerpo"])
        self.raiz.option_add("*TCombobox*Listbox.borderWidth", 0)
        e.layout("Luna.Vertical.TScrollbar", [("Vertical.Scrollbar.trough", {"sticky": "ns", "children": [
            ("Vertical.Scrollbar.thumb", {"expand": "1", "sticky": "nswe"})]})])
        e.configure("Luna.Vertical.TScrollbar", troughcolor=C.hundido, background=C.alto, bordercolor=C.hundido,
                    lightcolor=C.alto, darkcolor=C.alto, gripcount=0, width=px(8))
        e.map("Luna.Vertical.TScrollbar", background=[("active", C.mas_alto)])

    def selector(self, padre, variable, valores, ancho=None, mono=False, al_elegir=None):
        combo = ttk.Combobox(padre, textvariable=variable, values=valores, state="readonly", style="Luna.TCombobox",
                             font=F["mono"] if mono else F["cuerpo"], width=ancho or 10)
        if al_elegir:
            combo.bind("<<ComboboxSelected>>", lambda _e: al_elegir())
        return combo

    def etiqueta(self, padre, texto, estilo="cuerpo_sm", color=C.tenue, **opciones):
        return tk.Label(padre, text=texto, bg=padre.cget("bg"), fg=color, font=F[estilo], bd=0, padx=0, pady=0,
                        justify="left", anchor="w", **opciones)

    def icono(self, padre, nombre, color=C.tenue, tamano="ico"):
        return tk.Label(padre, text=ic(nombre), bg=padre.cget("bg"), fg=color, font=F[tamano], bd=0, padx=0, pady=0)

    def campo(self, padre, texto, variable, mono=False, oculto=False):
        """Etiqueta pequeña encima de un campo (como los <label> de la plantilla)."""
        bloque = tk.Frame(padre, bg=padre.cget("bg"))
        bloque.pack(fill="x", pady=(0, px(12)))
        self.etiqueta(bloque, texto).pack(anchor="w", pady=(0, px(4)))
        entrada = Entrada(bloque, variable, mono=mono, oculto=oculto)
        entrada.pack(fill="x")
        return entrada

    def cabecera_tarjeta(self, padre, titulo, icono=None, nota=None, grande=False, descripcion=None):
        fila = tk.Frame(padre, bg=padre.cget("bg"))
        fila.pack(fill="x", pady=(0, px(12)))
        textos = tk.Frame(fila, bg=padre.cget("bg"))
        textos.pack(side="left", fill="x", expand=True)
        self.etiqueta(textos, titulo, "titular_lg" if grande else "titular", C.primario).pack(anchor="w")
        if descripcion:
            d = self.etiqueta(textos, descripcion)
            d.pack(anchor="w", fill="x", pady=(px(4), 0))
            textos.bind("<Configure>", lambda e: d.configure(wraplength=max(200, e.width - px(10))), add="+")
        if nota:
            self.etiqueta(fila, nota, "mono_sm").pack(side="right")
        elif icono:
            self.icono(fila, icono, C.secundario if grande else C.tenue, "ico_lg" if grande else "ico").pack(side="right", anchor="n")
        return fila

    def separador(self, padre, arriba=12, abajo=12):
        tk.Frame(padre, bg=C.borde, height=1).pack(fill="x", pady=(px(arriba), px(abajo)))

    # ------------------------------------------------------------ apoyar y acerca de
    def apoyar(self):
        """Donaciones voluntarias (Yape y PayPal), licencia y aviso de proyecto no oficial."""
        if getattr(self, "ventana_apoyo", None) is not None and self.ventana_apoyo.winfo_exists():
            self.ventana_apoyo.deiconify()
            self.ventana_apoyo.lift()
            return
        v = self.ventana_apoyo = tk.Toplevel(self.raiz, bg=C.fondo)
        v.title("Apoyar el proyecto")
        v.resizable(False, False)
        if ICONO:
            try:
                v.iconbitmap(str(ICONO))
            except tk.TclError:
                pass
        tarjeta = Caja(v, relleno=24)
        tarjeta.pack(padx=px(24), pady=px(24))
        caja = tarjeta.cuerpo
        ancho = px(440)
        tk.Frame(caja, bg=C.tarjeta, width=ancho, height=0).pack()

        cab = tk.Frame(caja, bg=C.tarjeta)
        cab.pack(fill="x")
        logo = tk.Frame(cab, bg=C.peligro_cont, width=px(40), height=px(40))
        logo.pack_propagate(False)
        tk.Label(logo, text=ic("favorite") or "♥", bg=C.peligro_cont, fg=C.sobre_peligro_cont, font=F["ico_xl"]).pack(expand=True)
        logo.pack(side="left", anchor="n", padx=(0, px(12)))
        textos = tk.Frame(cab, bg=C.tarjeta)
        textos.pack(side="left", fill="x", expand=True)
        self.etiqueta(textos, "Apoya el proyecto", "titular_lg", C.texto).pack(anchor="w")
        self.etiqueta(textos, "Gratis y completo para todos", "cuerpo_sm").pack(anchor="w", pady=(px(4), 0))
        self.separador(caja, 16, 14)
        self.etiqueta(caja, "Si te gusta y quieres que siga mejorando, puedes apoyar con lo que quieras. Donar es "
                            "voluntario y no desbloquea nada: todos tienen todo.", "cuerpo_sm", C.texto,
                      wraplength=ancho).pack(anchor="w")

        hay_yape = bool(QR_YAPE or DONAR_YAPE_NUMERO)
        if hay_yape:
            bloque = Caja(caja, fondo=C.hundido, radio=8, relleno=14)
            bloque.pack(fill="x", pady=(px(14), 0))
            b = bloque.cuerpo
            self.etiqueta(b, "Yape", "titular", C.primario).pack(anchor="w")
            if QR_YAPE:
                try:
                    from PIL import Image
                    imagen = Image.open(QR_YAPE)
                    imagen.thumbnail((px(200), px(200)))
                    self.foto_yape = ImageTk.PhotoImage(imagen)
                    tk.Label(b, image=self.foto_yape, bg=C.hundido, bd=0).pack(pady=(px(10), 0))
                except Exception:  # imagen dañada: queda el número
                    pass
            if DONAR_YAPE_NUMERO:
                fila = tk.Frame(b, bg=C.hundido)
                fila.pack(fill="x", pady=(px(10), 0))
                datos = tk.Frame(fila, bg=C.hundido)
                datos.pack(side="left", fill="x", expand=True)
                self.etiqueta(datos, DONAR_YAPE_NUMERO, "mono", C.texto).pack(anchor="w")
                if DONAR_YAPE_NOMBRE:
                    self.etiqueta(datos, DONAR_YAPE_NOMBRE, "cuerpo_sm").pack(anchor="w")

                def copiar():
                    v.clipboard_clear()
                    v.clipboard_append(DONAR_YAPE_NUMERO.replace(" ", ""))
                    self.sistema("Número de Yape copiado.")

                Boton(fila, "Copiar número", comando=copiar, pequeno=True).pack(side="right")
        if DONAR_PAYPAL:
            Boton(caja, "Donar con PayPal", "open_in_new", variante="primario", lleno=True,
                  comando=lambda: webbrowser.open(DONAR_PAYPAL)).pack(fill="x", pady=(px(12), 0))
        if not hay_yape and not DONAR_PAYPAL:
            self.etiqueta(caja, "Los datos para donar se añadirán pronto.", "cuerpo_sm", C.contorno).pack(anchor="w", pady=(px(12), 0))

        self.separador(caja, 18, 14)
        self.etiqueta(caja, f"Luna AI {VERSION} · código abierto (GPL-3.0)", "cuerpo_sm", C.texto).pack(anchor="w")
        self.etiqueta(caja, AVISO_NO_OFICIAL, "cuerpo_sm", wraplength=ancho).pack(anchor="w", pady=(px(6), 0))
        enlaces = tk.Frame(caja, bg=C.tarjeta)
        enlaces.pack(fill="x", pady=(px(14), 0))

        def abrir(archivo):
            if archivo.exists():
                os.startfile(archivo)
            else:
                webbrowser.open(REPOSITORIO)

        Boton(enlaces, "Código", "link", pequeno=True, comando=lambda: webbrowser.open(REPOSITORIO)).pack(side="left")
        Boton(enlaces, "Términos", "info", pequeno=True, comando=lambda: abrir(ARCHIVO_TERMINOS)).pack(side="left", padx=(px(8), 0))
        Boton(enlaces, "Licencias", "info", pequeno=True, comando=lambda: abrir(ARCHIVO_TERCEROS)).pack(side="left", padx=(px(8), 0))
        Boton(enlaces, "Cerrar", pequeno=True, comando=v.destroy).pack(side="right")

    # ------------------------------------------------------------ bienvenida
    def necesita_bienvenida(self):
        env = leer_env()
        return not env.get("MC_JUGADOR") or not (env.get("GROQ_API_KEY") or env.get("GEMINI_API_KEY"))

    def bienvenida(self):
        """Primera vez: nombre, chica o chico, voz, nick de Minecraft y clave de Groq."""
        env = leer_env()
        self.raiz.withdraw()
        v = tk.Toplevel(self.raiz, bg=C.fondo)
        v.title("Bienvenida - crea tu asistente")
        v.resizable(False, False)
        if ICONO:
            try:
                v.iconbitmap(str(ICONO))
            except tk.TclError:
                pass
        tarjeta = Caja(v, relleno=24)
        tarjeta.pack(padx=px(32), pady=px(32))
        caja = tarjeta.cuerpo
        tk.Frame(caja, bg=C.tarjeta, width=px(512), height=0).pack()  # ancho de la tarjeta (como max-w-xl)

        cabecera = tk.Frame(caja, bg=C.tarjeta)
        cabecera.pack(fill="x")
        logo = tk.Frame(cabecera, bg=C.primario_cont, width=px(40), height=px(40))
        logo.pack_propagate(False)
        tk.Label(logo, text=ic("bedtime") or "☾", bg=C.primario_cont, fg=C.sobre_primario_cont, font=F["ico_xl"]).pack(expand=True)
        logo.pack(side="left", anchor="n", padx=(0, px(12)))
        textos = tk.Frame(cabecera, bg=C.tarjeta)
        textos.pack(side="left", fill="x", expand=True)
        self.etiqueta(textos, "Crea tu asistente para Minecraft", "titular_lg", C.texto).pack(anchor="w")
        self.etiqueta(textos, "Lo puedes cambiar después en la pestaña «Identidad».").pack(anchor="w", pady=(px(4), 0))
        Pildora(cabecera, "Bienvenida", punto=C.secundario).pack(side="right", anchor="n")
        self.separador(caja, 16, 18)

        nombre = tk.StringVar(value=env.get("ASISTENTE_NOMBRE", "") or "Luna")
        genero = tk.StringVar(value="chico" if env.get("ASISTENTE_GENERO", "").lower() == "chico" else "chica")
        voz = tk.StringVar()
        jugador = tk.StringVar(value=env.get("MC_JUGADOR", ""))
        clave = tk.StringVar(value=env.get("GROQ_API_KEY", ""))

        self.campo(caja, "¿Cómo se llama?", nombre)
        self.etiqueta(caja, "Es…").pack(anchor="w", pady=(0, px(4)))
        tiles = tk.Frame(caja, bg=C.tarjeta)
        tiles.pack(fill="x", pady=(0, px(12)))
        tiles.columnconfigure((0, 1), weight=1, uniform="g")
        opciones_genero = {}

        def pintar_genero():
            for valor, tarjeta_g in opciones_genero.items():
                elegido = genero.get() == valor
                tarjeta_g.colores(fondo=C.contenedor if elegido else C.hundido, borde=C.primario if elegido else C.borde)

        bloque_voz = tk.Frame(caja, bg=C.tarjeta)
        combo = None

        def poner_voces():
            opciones = [texto for _, texto in VOCES[genero.get()]]
            combo.configure(values=opciones)
            guardada = dict(VOCES[genero.get()]).get(env.get("ASISTENTE_VOZ", ""))
            voz.set(guardada or opciones[0])

        for col, (valor, texto) in enumerate((("chica", "Una chica"), ("chico", "Un chico"))):
            t = Caja(tiles, fondo=C.hundido, radio=8, relleno=10)
            Marca(t.cuerpo, texto, genero, valor, comando=lambda: (pintar_genero(), poner_voces())).pack(anchor="w")
            al_pulsar(t, lambda _e, val=valor: (genero.set(val), pintar_genero(), poner_voces()))
            t.grid(row=0, column=col, sticky="we", padx=(0, px(6)) if col == 0 else (px(6), 0))
            opciones_genero[valor] = t

        bloque_voz.pack(fill="x", pady=(0, px(12)))
        self.etiqueta(bloque_voz, "Su voz").pack(anchor="w", pady=(0, px(4)))
        fila_voz = tk.Frame(bloque_voz, bg=C.tarjeta)
        fila_voz.pack(fill="x")
        combo = self.selector(fila_voz, voz, [])
        combo.pack(side="left", fill="x", expand=True)
        Boton(fila_voz, "Probar", "volume_up", color_icono=C.primario,
              comando=lambda: self.probar_voz(self.voz_elegida(genero.get(), voz.get()), nombre.get())).pack(side="left", padx=(px(8), 0))
        poner_voces()
        pintar_genero()

        self.campo(caja, "Tu nick de Minecraft (a quién sigue y obedece)", jugador)
        bloque_clave = self.campo(caja, "Tu clave de Groq (gratis)", clave, mono=True, oculto=True)
        bloque_clave.master.pack_configure(pady=(0, px(4)))
        enlace = self.etiqueta(caja, "¿No tienes? Consíguela gratis en console.groq.com/keys →", "cuerpo_sm", C.primario, cursor="hand2")
        enlace.pack(anchor="w", pady=(0, px(18)))
        enlace.bind("<Button-1>", lambda _e: webbrowser.open("https://console.groq.com/keys"))

        def listo():
            n = nombre.get().strip()[:24]
            if not n or not jugador.get().strip() or not clave.get().strip():
                messagebox.showwarning("Bienvenida", "Rellena el nombre, tu nick de Minecraft y la clave de Groq.", parent=v)
                return
            guardar_env({
                "ASISTENTE_NOMBRE": n, "ASISTENTE_GENERO": genero.get(),
                "ASISTENTE_VOZ": self.voz_elegida(genero.get(), voz.get()),
                "MC_JUGADOR": jugador.get().strip(), "MC_BOT": nick_de(n), "GROQ_API_KEY": clave.get().strip(),
            })
            try:
                guardar_identidad({"nombre": n, "creador": jugador.get().strip()})
            except sqlite3.Error:
                pass
            cargar_asistente()
            v.destroy()

        Boton(caja, "Empezar", variante="exito", comando=listo, lleno=True).pack(fill="x")
        v.protocol("WM_DELETE_WINDOW", lambda: (v.destroy(), self.raiz.destroy(), sys.exit(0)))
        v.grab_set()
        self.raiz.wait_window(v)
        self.raiz.deiconify()

    def voz_elegida(self, genero, texto):
        return next((clave for clave, t in VOCES[genero] if t == texto), voz_por_defecto(genero))

    def probar_voz(self, voz, nombre):
        frase = f"¡Hola! Soy {nombre.strip() or NOMBRE}. ¿Qué hacemos hoy?"
        tono = "+18Hz" if voz == "es-MX-DaliaNeural" else "+0Hz"
        try:
            subprocess.Popen([python_consola(), "probar_voz.py", voz, tono, frase], cwd=CARPETA_VOZ, creationflags=SIN_VENTANA)
        except OSError as error:
            messagebox.showerror(NOMBRE, f"No pude reproducir la voz: {error}")

    # ------------------------------------------------------------ estructura
    def construir(self):
        # Barra superior: logo, nombre, estado general, Iniciar y Detener.
        barra = tk.Frame(self.raiz, bg=C.tarjeta, height=px(56))
        barra.pack(fill="x")
        barra.pack_propagate(False)
        tk.Frame(self.raiz, bg=C.borde, height=1).pack(fill="x")
        izquierda = tk.Frame(barra, bg=C.tarjeta)
        izquierda.pack(side="left", padx=px(16))
        logo = tk.Frame(izquierda, bg=C.primario_cont, width=px(32), height=px(32))
        logo.pack(side="left")
        logo.pack_propagate(False)
        tk.Label(logo, text=ic("bedtime") or "☾", bg=C.primario_cont, fg=C.sobre_primario_cont, font=F["ico_lg"]).pack(expand=True)
        self.etiqueta(izquierda, NOMBRE, "titular", C.texto).pack(side="left", padx=(px(12), px(8)))
        self.etiqueta(izquierda, "Panel de control", "mono_sm").pack(side="left", pady=(px(3), 0))
        derecha = tk.Frame(barra, bg=C.tarjeta)
        derecha.pack(side="right", padx=px(16))
        self.btn_detener = Boton(derecha, "Detener", "stop", comando=self.detener)
        self.btn_detener.pack(side="right")
        self.btn_detener.estado(False)
        self.btn_iniciar = Boton(derecha, "Iniciar", "play_arrow", "exito", comando=self.iniciar)
        self.btn_iniciar.pack(side="right", padx=(0, px(12)))
        self.insignia = Pildora(derecha, f"{g('Apagada', 'Apagado')}", punto=C.contorno)
        self.insignia.pack(side="right", padx=(0, px(12)))
        Boton(derecha, "Apoyar", "favorite", color_icono=C.peligro, comando=self.apoyar).pack(side="right", padx=(0, px(12)))

        cuerpo = tk.Frame(self.raiz, bg=C.fondo)
        cuerpo.pack(fill="both", expand=True, padx=px(16), pady=px(16))
        cuerpo.columnconfigure(0, minsize=px(292))
        cuerpo.columnconfigure(1, weight=1)
        cuerpo.columnconfigure(2, minsize=px(292))
        cuerpo.rowconfigure(0, weight=1)

        izquierda = Desplazable(cuerpo)
        izquierda.grid(row=0, column=0, sticky="nsew", padx=(0, px(16)))
        self.construir_config(izquierda.cuerpo)
        self.construir_estados(izquierda.cuerpo)

        self.construir_centro(cuerpo)

        derecha = Desplazable(cuerpo)
        derecha.grid(row=0, column=2, sticky="nsew", padx=(px(16), 0))
        self.construir_estadisticas(derecha.cuerpo)
        self.construir_skin(derecha.cuerpo)

    def construir_config(self, padre):
        tarjeta = Caja(padre)
        tarjeta.pack(fill="x")
        t = tarjeta.cuerpo
        self.cabecera_tarjeta(t, "Configuración", "tune")
        self.v_jugador = tk.StringVar()
        self.v_auto = tk.BooleanVar(value=True)
        self.v_puerto = tk.StringVar()
        self.v_groq = tk.StringVar()
        self.v_groq2 = tk.StringVar()
        self.v_gemini = tk.StringVar()
        self.v_gemini2 = tk.StringVar()
        self.v_voz_activa = tk.BooleanVar(value=True)
        self.v_tiktok = tk.BooleanVar(value=False)
        self.v_usuario_tt = tk.StringVar()

        self.campo(t, "Tu nick en Minecraft", self.v_jugador)
        bloque = tk.Frame(t, bg=C.tarjeta)
        bloque.pack(fill="x", pady=(0, px(12)))
        self.etiqueta(bloque, "Puerto LAN").pack(anchor="w", pady=(0, px(4)))
        fila = tk.Frame(bloque, bg=C.tarjeta)
        fila.pack(fill="x")
        Marca(fila, "Automático", self.v_auto, comando=self.actualizar_puerto).pack(side="left")
        self.e_puerto = Entrada(fila, self.v_puerto, mono=True, ancho=7, justificar="right")
        self.e_puerto.pack(side="right")
        self.campo(t, "Clave de Groq (acciones y charla)", self.v_groq, mono=True, oculto=True)
        self.campo(t, "Clave de Groq 2 (otra cuenta, más cuota)", self.v_groq2, mono=True, oculto=True)
        self.campo(t, "Clave de Gemini (TikTok y respaldo)", self.v_gemini, mono=True, oculto=True)
        self.campo(t, "Clave de Gemini 2 (otra cuenta, más cuota)", self.v_gemini2, mono=True, oculto=True)
        self.separador(t, 0, 8)
        for texto, var, comando in (("Voz y micrófono (tecla V)", self.v_voz_activa, None),
                                    ("Conectar TikTok Live (directo)", self.v_tiktok, self.actualizar_tiktok)):
            Marca(t, texto, var, comando=comando, fuente="cuerpo_sm").pack(anchor="w", pady=(0, px(6)))
        tk.Frame(t, bg=C.tarjeta, height=px(6)).pack()
        self.e_tiktok = self.campo(t, "Usuario de TikTok (sin @)", self.v_usuario_tt, mono=True)
        Boton(t, "Guardar configuración", variante="primario", comando=self.guardar_config, lleno=True).pack(fill="x")

    def construir_estados(self, padre):
        tarjeta = Caja(padre)
        tarjeta.pack(fill="x", pady=(px(16), 0))
        t = tarjeta.cuerpo
        self.cabecera_tarjeta(t, "Estado", nota=f"{len(self.componentes)} módulos")
        self.puntos = {}
        for comp in self.componentes.values():
            fila = tk.Frame(t, bg=C.tarjeta)
            fila.pack(fill="x", pady=(0, px(8)))
            punto = tk.Canvas(fila, width=px(8), height=px(8), bg=C.tarjeta, highlightthickness=0)
            punto.create_oval(0, 0, px(8) - 1, px(8) - 1, fill=C.contorno, outline="", tags="p")
            punto.pack(side="left", padx=(0, px(8)))
            self.etiqueta(fila, comp.nombre, "cuerpo_sm", C.texto).pack(side="left")
            detalle = self.etiqueta(fila, "apagado", "mono_sm")
            detalle.pack(side="right")
            self.puntos[comp.clave] = (punto, detalle)

    # ----------------------------------------------------------- centro
    def construir_centro(self, padre):
        centro = tk.Frame(padre, bg=C.fondo)
        centro.grid(row=0, column=1, sticky="nsew")
        nav = Caja(centro, radio=12, relleno=4)
        nav.pack(fill="x", pady=(0, px(12)))
        self.contenido = tk.Frame(centro, bg=C.fondo)
        self.contenido.pack(fill="both", expand=True)
        self.paginas, self.pestanas = {}, {}
        self.pagina_actual = None
        secciones = [
            ("conversacion", "Conversación", self.construir_conversacion),
            ("donde", "Dónde jugar", self.construir_donde),
            ("identidad", "Identidad y memoria", self.construir_memoria),
            ("cerebro", "Cerebro", self.construir_cerebro),
            ("voz", "Voz", self.construir_voz),
            ("orbe", "Orbe", self.construir_orbe),
            ("tiktok", "TikTok", self.construir_tiktok),
        ]
        self.registros = {}
        for clave, texto, constructor in secciones:
            boton = Boton(nav.cuerpo, texto, variante="pestana", comando=lambda c=clave: self.mostrar_pagina(c))
            boton.pack(side="left", padx=(0, px(4)))
            self.pestanas[clave] = boton
            pagina = Caja(self.contenido, relleno=16 if clave == "conversacion" else 24, expandir=True)
            self.paginas[clave] = pagina
            constructor(pagina.cuerpo)
        self.mostrar_pagina("conversacion")

    def mostrar_pagina(self, clave):
        if self.pagina_actual:
            self.paginas[self.pagina_actual].pack_forget()
            self.pestanas[self.pagina_actual].poner(variante="pestana")
        self.paginas[clave].pack(fill="both", expand=True)
        self.pestanas[clave].poner(variante="pestana_activa")
        self.pagina_actual = clave
        if clave == "identidad":
            self.mostrar_recuerdos()

    def pagina_desplazable(self, padre):
        """Contenido largo (Dónde jugar, Identidad): se desplaza con la rueda si la ventana es baja."""
        d = Desplazable(padre, bg=C.tarjeta)
        d.pack(fill="both", expand=True)
        return d.cuerpo

    def filtros(self, padre, opciones, registro):
        fila = tk.Frame(padre, bg=padre.cget("bg"))
        fila.pack(fill="x", pady=(0, px(12)))
        botones = {}

        def elegir(categoria):
            for cat, b in botones.items():
                b.poner(variante="filtro_activo" if cat == categoria else "filtro")
            registro.filtrar(categoria)

        for texto, categoria in opciones:
            b = Boton(fila, texto, variante="filtro", pequeno=True, comando=lambda c=categoria: elegir(c))
            b.pack(side="left", padx=(0, px(4)))
            botones[categoria] = b
        elegir(None)
        return fila

    def kpis(self, padre, titulos):
        fila = tk.Frame(padre, bg=padre.cget("bg"))
        fila.pack(fill="x", pady=(0, px(16)))
        valores = {}
        for col, (clave, titulo, color) in enumerate(titulos):
            fila.columnconfigure(col, weight=1, uniform="kpi")
            t = Caja(fila, fondo=C.hundido, radio=8, relleno=12)
            t.grid(row=0, column=col, sticky="we", padx=(0 if col == 0 else px(6), 0 if col == len(titulos) - 1 else px(6)))
            self.etiqueta(t.cuerpo, titulo).pack(anchor="w")
            valores[clave] = self.etiqueta(t.cuerpo, "—", "mono_kpi", color)
            valores[clave].pack(anchor="w", pady=(px(4), 0))
        return valores

    def construir_conversacion(self, p):
        barra = tk.Frame(p, bg=C.tarjeta)
        barra.pack(fill="x", pady=(0, px(12)))
        Marca(barra, "Mostrar acciones", self.mostrar_acciones).pack(side="left")
        Boton(barra, "Limpiar", "delete_sweep", pequeno=True, comando=lambda: self.vaciar(self.txt_charla)).pack(side="right")

        # Ensayo del directo: el mensaje llega como un comentario "!ia" de TikTok (con su cola y su disculpa).
        ensayo = Caja(p, fondo=C.contenedor, radio=8, relleno=12)
        ensayo.pack(side="bottom", fill="x")
        e = ensayo.cuerpo
        self.v_como_tiktok = tk.BooleanVar(value=False)
        Marca(e, "Como espectador de TikTok (ensayo del directo)", self.v_como_tiktok, fuente="cuerpo_sm").pack(side="left")
        self.v_espectador = tk.StringVar(value="espectador_prueba")
        Entrada(e, self.v_espectador, mono=True, ancho=18).pack(side="left", padx=(px(12), 0))
        Boton(e, "Simular regalo", "redeem", color_icono=C.primario, pequeno=True, comando=self.simular_regalo).pack(side="right")

        envio = tk.Frame(p, bg=C.tarjeta)
        envio.pack(side="bottom", fill="x", pady=(px(12), px(12)))
        self.v_mensaje = tk.StringVar()
        entrada = Entrada(envio, self.v_mensaje)
        entrada.pack(side="left", fill="x", expand=True)
        entrada.e.bind("<Return>", lambda _e: self.enviar_mensaje())
        Boton(envio, f"Enviar a {NOMBRE}", "send", "primario", comando=self.enviar_mensaje).pack(side="left", padx=(px(8), 0))

        feed = Caja(p, fondo=C.hundido, radio=8, relleno=16, expandir=True)
        feed.pack(fill="both", expand=True)
        pie = tk.Frame(feed.cuerpo, bg=C.hundido)
        pie.pack(side="bottom", fill="x")
        tk.Frame(pie, bg=C.borde, height=1).pack(fill="x", pady=(px(8), px(10)))
        self.lbl_pista = self.etiqueta(pie, "Pulsa «Iniciar» arriba para conectar la sesión en vivo.")
        self.lbl_pista.pack(side="left")
        self.lbl_modo = self.etiqueta(pie, "Modo espera", "mono_sm")
        self.lbl_modo.pack(side="right")
        t = tk.Text(feed.cuerpo, bg=C.hundido, fg=C.texto, relief="flat", bd=0, highlightthickness=0, wrap="word", state="disabled",
                    font=F["cuerpo"], cursor="arrow", tabs=(px(78),), spacing1=px(2), selectbackground=C.primario_cont,
                    selectforeground=C.texto, padx=0, pady=0)
        barra_d = ttk.Scrollbar(feed.cuerpo, orient="vertical", command=t.yview, style="Luna.Vertical.TScrollbar")
        t.configure(yscrollcommand=barra_d.set)
        barra_d.pack(side="right", fill="y")
        t.pack(fill="both", expand=True)
        sangria = px(78)
        t.tag_configure("hora", foreground=C.tenue, font=F["mono_sm"])
        t.tag_configure("nombre", font=F["etiqueta"])
        t.tag_configure("tu", foreground=C.secundario)
        t.tag_configure("luna", foreground=C.primario)
        t.tag_configure("tiktok", foreground=C.terciario)
        t.tag_configure("cuerpo", foreground=C.texto, lmargin1=sangria, lmargin2=sangria, spacing3=px(12), spacing1=px(3))
        t.tag_configure("accion", foreground=C.tenue, font=F["mono_sm"], background=C.tarjeta, lmargin1=px(8), lmargin2=sangria,
                        spacing1=px(6), spacing3=px(14), rmargin=px(4))
        t.tag_configure("accion_ico", foreground=C.secundario, font=F["ico_sm"], background=C.tarjeta)
        t.tag_configure("sistema", foreground=C.contorno, font=F["cuerpo_sm"], lmargin2=sangria, spacing3=px(10))
        self.txt_charla = t

    def construir_donde(self, padre):
        p = self.pagina_desplazable(padre)
        self.v_donde = tk.StringVar(value="lan")
        self.v_servidor = tk.StringVar()
        self.v_cuenta = tk.StringVar(value=CUENTAS["offline"])
        self.v_nombre_bot = tk.StringVar(value=nick_de(NOMBRE))
        self.v_version = tk.StringVar(value=VERSIONES[0])
        self.v_chat = tk.StringVar(value=MODOS_CHAT["publico"])
        self.cabecera_tarjeta(p, f"¿Dónde juega {NOMBRE}?", "public", grande=True,
                              descripcion=f"Elige si {NOMBRE} se conecta a tu partida local en LAN o a un servidor dedicado.")
        modos = tk.Frame(p, bg=C.tarjeta)
        modos.pack(fill="x", pady=(0, px(16)))
        modos.columnconfigure((0, 1), weight=1, uniform="m")
        self.tarjetas_modo = {}
        for col, (valor, titulo, texto) in enumerate((
                ("lan", "En mi mundo abierto en LAN", "El puerto se detecta solo automáticamente en tu red local."),
                ("servidor", "En un servidor (de amigos o propio)", "Conecta mediante dominio o dirección IP con puerto."))):
            t = Caja(modos, fondo=C.hundido, radio=12, relleno=16)
            t.grid(row=0, column=col, sticky="nsew", padx=(0, px(6)) if col == 0 else (px(6), 0))
            fila = tk.Frame(t.cuerpo, bg=C.hundido)
            fila.pack(fill="x")
            Marca(fila, "", self.v_donde, valor, comando=self.actualizar_donde).pack(side="left", anchor="n")
            textos = tk.Frame(fila, bg=C.hundido)
            textos.pack(side="left", fill="x", expand=True)
            self.etiqueta(textos, titulo, "titulo", C.texto).pack(anchor="w")
            d = self.etiqueta(textos, texto)
            d.pack(anchor="w", fill="x", pady=(px(4), 0))
            textos.bind("<Configure>", lambda e, lbl=d: lbl.configure(wraplength=max(120, e.width)), add="+")
            al_pulsar(t, lambda _e, v=valor: (self.v_donde.set(v), self.actualizar_donde()))
            self.tarjetas_modo[valor] = t

        self.marco_servidor = tk.Frame(p, bg=C.tarjeta)
        self.marco_servidor.pack(fill="x")
        self.e_servidor = self.campo(self.marco_servidor, "Dirección del servidor (ej.: play.amigos.net o 123.45.67.89:25570)",
                                     self.v_servidor, mono=True)
        bloque = tk.Frame(self.marco_servidor, bg=C.tarjeta)
        bloque.pack(fill="x", pady=(0, px(12)))
        self.etiqueta(bloque, f"Cuenta de {NOMBRE}").pack(anchor="w", pady=(0, px(4)))
        self.combo_cuenta = self.selector(bloque, self.v_cuenta, list(CUENTAS.values()), al_elegir=self.actualizar_donde)
        self.combo_cuenta.pack(fill="x")
        self.lbl_cuenta = self.etiqueta(bloque, "")
        self.lbl_cuenta.pack(anchor="w", fill="x", pady=(px(4), 0))
        bloque.bind("<Configure>", lambda e: self.lbl_cuenta.configure(wraplength=e.width), add="+")
        self.e_nombre_bot = self.campo(self.marco_servidor, f"Nombre de {NOMBRE} en el juego (sin cuenta)", self.v_nombre_bot)

        dos = tk.Frame(p, bg=C.tarjeta)
        dos.pack(fill="x", pady=(0, px(16)))
        dos.columnconfigure((0, 1), weight=1, uniform="d")
        for col, (titulo, var, valores, mono) in enumerate((("Versión de Minecraft", self.v_version, VERSIONES, True),
                                                            ("Chat del juego", self.v_chat, list(MODOS_CHAT.values()), False))):
            b = tk.Frame(dos, bg=C.tarjeta)
            b.grid(row=0, column=col, sticky="we", padx=(0, px(6)) if col == 0 else (px(6), 0))
            self.etiqueta(b, titulo).pack(anchor="w", pady=(0, px(4)))
            self.selector(b, var, valores, mono=mono).pack(fill="x")

        nota = Caja(p, fondo=C.aviso_cont, borde=None, radio=8, relleno=12)
        nota.pack(fill="x")
        self.icono(nota.cuerpo, "info", C.sobre_aviso_cont, "ico_lg").pack(side="left", anchor="n", padx=(0, px(12)))
        texto_nota = self.etiqueta(nota.cuerpo, (
            "Solo tú (tu nick de Minecraft) puedes darle órdenes: el resto de jugadores del servidor no "
            f"{g('la', 'lo')} controla. Ojo: los servidores públicos grandes (Hypixel, minijuegos…) prohíben los bots y pueden "
            f"{g('banearla', 'banearlo')}. Úsa{g('la', 'lo')} en servidores propios o de amigos que lo permitan."), color=C.sobre_aviso_cont)
        texto_nota.pack(side="left", fill="x", expand=True)
        nota.cuerpo.bind("<Configure>", lambda e: texto_nota.configure(wraplength=max(200, e.width - px(40))), add="+")
        pie = tk.Frame(p, bg=C.tarjeta)
        pie.pack(fill="x", pady=(px(16), 0))
        Boton(pie, "Guardar", "save", "primario", comando=self.guardar_config).pack(side="right")

    def actualizar_donde(self):
        en_servidor = self.v_donde.get() == "servidor"
        for valor, t in self.tarjetas_modo.items():
            elegido = self.v_donde.get() == valor
            t.colores(fondo=C.contenedor if elegido else C.hundido, borde=C.primario if elegido else C.borde)
        self.e_servidor.estado(en_servidor)
        self.combo_cuenta.configure(state="readonly" if en_servidor else "disabled")
        microsoft = self.cuenta() == "microsoft"
        self.e_nombre_bot.estado(en_servidor and not microsoft)
        self.lbl_cuenta.configure(text=(
            f"{NOMBRE} necesita su propia cuenta de Minecraft comprada (no puede ser la tuya, porque no se puede entrar dos veces). "
            "La primera vez el panel te mostrará un código para iniciar sesión en microsoft.com/link."
            if microsoft else
            f"Para servidores no premium (online-mode=false) y tu mundo LAN. Los servidores premium {g('la', 'lo')} rechazarán."))
        if hasattr(self, "e_puerto"):
            self.e_puerto.estado(not (en_servidor or self.v_auto.get()))

    def cuenta(self):
        return next((k for k, v in CUENTAS.items() if v == self.v_cuenta.get()), "offline")

    def modo_chat(self):
        return next((k for k, v in MODOS_CHAT.items() if v == self.v_chat.get()), "publico")

    def ajustes_juego(self):
        """Variables de .env que dependen de la pestaña "Dónde jugar"."""
        version = self.v_version.get()
        return {
            "MC_SERVIDOR": self.v_servidor.get().strip() if self.v_donde.get() == "servidor" else "",
            "MC_CUENTA": self.cuenta(),
            "MC_BOT": self.v_nombre_bot.get().strip() or nick_de(NOMBRE),
            "MC_VERSION": "" if version == VERSIONES[0] else version,
            "MC_CHAT": self.modo_chat(),
        }

    def construir_memoria(self, padre):
        p = self.pagina_desplazable(padre)
        self.cabecera_tarjeta(p, f"Quién es {NOMBRE}", grande=True, descripcion=(
            f"Esto lo sabe siempre y nunca se borra. Responde con ello si le preguntan quién es o quién {g('la', 'lo')} creó."))
        self.v_id = {clave: tk.StringVar() for clave in ("nombre", "creador", "fecha_creacion")}
        rejilla = tk.Frame(p, bg=C.tarjeta)
        rejilla.pack(fill="x", pady=(0, px(12)))
        for col, (clave, texto) in enumerate((("nombre", "Nombre"), ("creador", "Creador"), ("fecha_creacion", "Fecha de creación (AAAA-MM-DD)"))):
            rejilla.columnconfigure(col, weight=1, uniform="id")
            b = tk.Frame(rejilla, bg=C.tarjeta)
            b.grid(row=0, column=col, sticky="we", padx=(0 if col == 0 else px(6), 0 if col == 2 else px(6)))
            self.etiqueta(b, texto).pack(anchor="w", pady=(0, px(4)))
            Entrada(b, self.v_id[clave], mono=clave == "fecha_creacion").pack(fill="x")
        env = leer_env()
        self.v_genero = tk.StringVar(value="chico" if ES_CHICO else "chica")
        self.v_voz = tk.StringVar()
        fila = tk.Frame(p, bg=C.tarjeta)
        fila.pack(fill="x", pady=(0, px(12)))
        generos = tk.Frame(fila, bg=C.tarjeta)
        generos.pack(side="left", anchor="s", pady=(0, px(6)))
        for valor, texto in (("chica", "Chica"), ("chico", "Chico")):
            Marca(generos, texto, self.v_genero, valor, comando=self.poner_voces).pack(side="left", padx=(0, px(14)))
        bloque_voz = tk.Frame(fila, bg=C.tarjeta)
        bloque_voz.pack(side="left", fill="x", expand=True, padx=(px(8), px(8)))
        self.etiqueta(bloque_voz, "Voz").pack(anchor="w", pady=(0, px(4)))
        self.combo_voz = self.selector(bloque_voz, self.v_voz, [])
        self.combo_voz.pack(fill="x")
        Boton(fila, "Probar", "volume_up", color_icono=C.secundario, comando=lambda: self.probar_voz(
            self.voz_elegida(self.v_genero.get(), self.v_voz.get()), self.v_id["nombre"].get())).pack(side="left", anchor="s")
        self.poner_voces(env.get("ASISTENTE_VOZ", ""))
        self.etiqueta(p, "Propósito (para qué existe)").pack(anchor="w", pady=(0, px(4)))
        marco = tk.Frame(p, bg=C.hundido, highlightthickness=1, highlightbackground=C.borde)
        marco.pack(fill="x")
        self.txt_proposito = tk.Text(marco, height=3, bg=C.hundido, fg=C.texto, insertbackground=C.texto, relief="flat", bd=0,
                                     wrap="word", font=F["cuerpo"], padx=px(10), pady=px(8), highlightthickness=0,
                                     selectbackground=C.primario_cont)
        self.txt_proposito.pack(fill="x")
        pie = tk.Frame(p, bg=C.tarjeta)
        pie.pack(fill="x", pady=(px(12), 0))
        Boton(pie, "Guardar identidad", "save", "primario", comando=self.guardar_identidad).pack(side="right")

        # Personalidad: se aplica al momento (también con Luna en marcha).
        self.separador(p, 20, 20)
        self.cabecera_tarjeta(p, "Personalidad", "theater_comedy", descripcion=(
            f"Cómo habla y reacciona {NOMBRE} en el juego y en el directo. Marca una o varias: si eliges varias, las mezcla "
            "según el momento. Siempre obedece tus órdenes, pero con su actitud. Se aplica al instante, sin reiniciar."))
        validas = [clave for clave, *_ in personalidades()]
        guardadas = [m.strip() for m in leer_env().get("ASISTENTE_PERSONALIDAD", "").split(",")]
        self.elegidas = [m for m in validas if m in guardadas]
        if len(self.elegidas) > 1:
            self.elegidas = [m for m in self.elegidas if m != "natural"]
        self.elegidas = self.elegidas or ["natural"]
        atajos = tk.Frame(p, bg=C.tarjeta)
        atajos.pack(fill="x", pady=(0, px(10)))
        Boton(atajos, "Todas", "check_box", pequeno=True, color_icono=C.primario,
              comando=lambda: self.poner_personalidades([m for m in validas if m != "natural"])).pack(side="left")
        Boton(atajos, "Solo natural", "sentiment_satisfied", pequeno=True,
              comando=lambda: self.poner_personalidades(["natural"])).pack(side="left", padx=(px(6), 0))
        self.lbl_elegidas = self.etiqueta(atajos, "", "mono_sm", C.primario)
        self.lbl_elegidas.pack(side="right")
        intensidad = leer_env().get("ASISTENTE_INTENSIDAD", "5")
        self.v_intensidad = tk.IntVar(value=int(intensidad) if intensidad.isdigit() and 1 <= int(intensidad) <= 10 else 5)
        rejilla_p = tk.Frame(p, bg=C.tarjeta)
        rejilla_p.pack(fill="x", pady=(0, px(14)))
        self.tarjetas_personalidad, self.marcas_personalidad = {}, {}
        for i, (clave, nombre, icono, descripcion) in enumerate(personalidades()):
            col, fil = i % 3, i // 3
            rejilla_p.columnconfigure(col, weight=1, uniform="p")
            t = Caja(rejilla_p, fondo=C.hundido, radio=10, relleno=12)
            t.grid(row=fil, column=col, sticky="nsew", padx=(0 if col == 0 else px(5), 0 if col == 2 else px(5)), pady=(0, px(10)))
            cab = tk.Frame(t.cuerpo, bg=C.hundido)
            cab.pack(fill="x")
            self.icono(cab, icono, C.primario if i % 2 == 0 else C.secundario, "ico_lg").pack(side="left", padx=(0, px(8)))
            self.etiqueta(cab, nombre, "titulo", C.texto).pack(side="left")
            marca = self.icono(cab, "check_box_outline_blank", C.contorno)
            marca.pack(side="right")
            self.marcas_personalidad[clave] = marca
            d = self.etiqueta(t.cuerpo, descripcion)
            d.pack(anchor="w", fill="x", pady=(px(6), 0))
            t.cuerpo.bind("<Configure>", lambda e, lbl=d: lbl.configure(wraplength=max(100, e.width)), add="+")
            al_pulsar(t, lambda _e, c=clave: self.elegir_personalidad(c))
            self.tarjetas_personalidad[clave] = t
        fila_i = tk.Frame(p, bg=C.tarjeta)
        fila_i.pack(fill="x")
        self.etiqueta(fila_i, "Intensidad", "cuerpo_sm", C.texto).pack(side="left")
        self.lbl_intensidad = self.etiqueta(fila_i, "", "mono_sm", C.primario)
        self.lbl_intensidad.pack(side="right")
        Deslizador(p, self.v_intensidad, al_mover=self.pintar_personalidad, al_soltar=self.aplicar_personalidad).pack(fill="x", pady=(px(4), 0))
        self.etiqueta(p, "1 = apenas se nota · 10 = exagerada y sin filtro (nunca insulta de verdad ni dice groserías fuertes).",
                      "cuerpo_sm", C.contorno).pack(anchor="w", pady=(px(4), 0))
        fila_a = tk.Frame(p, bg=C.tarjeta)
        fila_a.pack(fill="x", pady=(px(14), 0))
        textos_a = tk.Frame(fila_a, bg=C.tarjeta)
        textos_a.pack(side="left", fill="x", expand=True)
        self.etiqueta(textos_a, "Forma de hablar", "cuerpo_sm", C.texto).pack(anchor="w")
        self.etiqueta(textos_a, "Su jerga y expresiones. Para que también suene de ahí, elige una voz de ese país arriba.",
                      color=C.contorno).pack(anchor="w")
        acento = leer_env().get("ASISTENTE_ACENTO", "neutro")
        self.v_acento = tk.StringVar(value=ACENTOS.get(acento, ACENTOS["neutro"]))
        self.selector(fila_a, self.v_acento, list(ACENTOS.values()), ancho=18, al_elegir=self.aplicar_acento).pack(side="right")

        fila_c = tk.Frame(p, bg=C.tarjeta)
        fila_c.pack(fill="x", pady=(px(14), 0))
        textos_c = tk.Frame(fila_c, bg=C.tarjeta)
        textos_c.pack(side="left", fill="x", expand=True)
        self.etiqueta(textos_c, "Comentarios espontáneos", "cuerpo_sm", C.texto).pack(anchor="w")
        self.etiqueta(textos_c, "Lo que dice sola cuando llevan rato callados. «Solo frases» no gasta IA.",
                      color=C.contorno).pack(anchor="w")
        modo = leer_env().get("LUNA_COMENTARIOS", "ia")
        self.v_comentarios = tk.StringVar(value=COMENTARIOS.get(modo, COMENTARIOS["ia"]))
        self.selector(fila_c, self.v_comentarios, list(COMENTARIOS.values()), ancho=18,
                      al_elegir=self.aplicar_comentarios).pack(side="right")
        self.pintar_personalidad()

        # Lo que ha aprendido
        self.separador(p, 20, 20)
        cab = tk.Frame(p, bg=C.tarjeta)
        cab.pack(fill="x", pady=(0, px(12)))
        self.etiqueta(cab, "Lo que ha aprendido", "titular", C.primario).pack(side="left")
        Boton(cab, "Actualizar", "refresh", pequeno=True, comando=self.mostrar_recuerdos).pack(side="right")
        tiles = tk.Frame(p, bg=C.tarjeta)
        tiles.pack(fill="x", pady=(0, px(12)))
        self.lbl_recuerdos = {}
        for i, (clave, icono, texto) in enumerate((("charla", "chat_bubble", "mensajes"), ("hechos", "psychology", "datos"),
                                                   ("resumenes", "summarize", "resúmenes"), ("lugares", "location_on", "lugares"),
                                                   ("estaciones", "construction", "mesas y hornos"), ("bitacora", "bolt", "acciones"))):
            col, fil = i % 3, i // 3
            tiles.columnconfigure(col, weight=1, uniform="t")
            t = Caja(tiles, fondo=C.hundido, radio=8, relleno=12)
            t.grid(row=fil, column=col, sticky="we", padx=(0 if col == 0 else px(5), 0 if col == 2 else px(5)), pady=(0, px(10)))
            self.icono(t.cuerpo, icono, C.primario if i % 2 == 0 else C.secundario).pack(side="left", padx=(0, px(8)))
            self.lbl_recuerdos[clave] = (self.etiqueta(t.cuerpo, f"0 {texto}", "mono", C.texto), texto)
            self.lbl_recuerdos[clave][0].pack(side="left")
        borrar = Caja(p, fondo=C.contenedor, radio=8, relleno=12)
        borrar.pack(fill="x")
        Boton(borrar.cuerpo, f"Borrar memoria de {NOMBRE}", "delete", "peligro", comando=self.borrar_memoria).pack(side="right", padx=(px(12), 0))
        aviso = self.etiqueta(borrar.cuerpo, "Borra conversaciones, datos aprendidos, resúmenes de sesiones, lugares, mesas y hornos "
                                             "recordados y animales vistos. Conserva solo su identidad (nombre, creador, fecha y propósito).")
        aviso.pack(side="left", fill="x", expand=True)
        borrar.cuerpo.bind("<Configure>", lambda e: aviso.configure(wraplength=max(200, e.width - px(260))), add="+")
        self.cargar_identidad()

    def elegir_personalidad(self, clave):
        """Clic en una tarjeta: marca o desmarca. «Natural» va sola: con otras no tiene sentido."""
        if clave == "natural":
            elegidas = ["natural"]
        elif clave in self.elegidas:
            elegidas = [m for m in self.elegidas if m != clave]
        else:
            elegidas = [m for m in self.elegidas if m != "natural"] + [clave]
        self.poner_personalidades(elegidas or ["natural"])

    def poner_personalidades(self, elegidas):
        orden = [clave for clave, *_ in personalidades()]
        self.elegidas = sorted(elegidas, key=orden.index)
        self.pintar_personalidad()
        self.aplicar_personalidad()

    def pintar_personalidad(self):
        for clave, t in self.tarjetas_personalidad.items():
            elegida = clave in self.elegidas
            t.colores(fondo=C.contenedor if elegida else C.hundido, borde=C.primario if elegida else C.borde)
            self.marcas_personalidad[clave].configure(text=ic("check_box" if elegida else "check_box_outline_blank"),
                                                      fg=C.primario if elegida else C.contorno)
        n = self.v_intensidad.get()
        self.lbl_intensidad.configure(text=f"{n}/10 · {nivel_intensidad(n)}")
        cuantas = len(self.elegidas)
        self.lbl_elegidas.configure(text="" if self.elegidas == ["natural"] else f"{cuantas} elegida{'s' if cuantas > 1 else ''}"
                                    + (" · se mezclan" if cuantas > 1 else ""))

    def aplicar_personalidad(self):
        modo, n = ",".join(self.elegidas), self.v_intensidad.get()
        antes = leer_env()
        if antes.get("ASISTENTE_PERSONALIDAD") == modo and antes.get("ASISTENTE_INTENSIDAD") == str(n):
            return
        guardar_env({"ASISTENTE_PERSONALIDAD": modo, "ASISTENTE_INTENSIDAD": str(n)})
        nombres = " + ".join(nom for clave, nom, _i, _d in personalidades() if clave in self.elegidas)
        if self.componentes["cerebro"].vivo:
            self.enviar_ws(f"PERSONALIDAD:{modo}:{n}")
            self.sistema(f"Personalidad: {nombres} (intensidad {n}/10). Ya habla así.")
        else:
            self.sistema(f"Personalidad: {nombres} (intensidad {n}/10). Se usará al iniciar.")

    def aplicar_acento(self):
        clave = next((k for k, v in ACENTOS.items() if v == self.v_acento.get()), "neutro")
        guardar_env({"ASISTENTE_ACENTO": clave})
        if self.componentes["cerebro"].vivo:
            self.enviar_ws(f"ACENTO:{clave}")
            self.sistema(f"Forma de hablar: {self.v_acento.get()}. Ya habla así.")
        else:
            self.sistema(f"Forma de hablar: {self.v_acento.get()}. Se usará al iniciar.")

    def aplicar_comentarios(self):
        clave = next((k for k, v in COMENTARIOS.items() if v == self.v_comentarios.get()), "ia")
        guardar_env({"LUNA_COMENTARIOS": clave})
        if self.componentes["cerebro"].vivo:
            self.enviar_ws(f"COMENTARIOS:{clave}")
            self.sistema(f"Comentarios espontáneos: {self.v_comentarios.get()}. Ya aplicado.")
        else:
            self.sistema(f"Comentarios espontáneos: {self.v_comentarios.get()}. Se usará al iniciar.")

    def aplicar_espera_tiktok(self):
        segundos = self.v_espera_tt.get().split()[0]
        guardar_env({"TIKTOK_COOLDOWN_S": segundos})
        cuando = "al reiniciar (Detener e Iniciar)" if self.componentes["tiktok"].vivo else "al iniciar"
        self.sistema(f"TikTok: una respuesta cada {segundos} s. Se aplica {cuando}.")

    def poner_voces(self, guardada=""):
        opciones = [texto for _, texto in VOCES[self.v_genero.get()]]
        self.combo_voz.configure(values=opciones)
        self.v_voz.set(dict(VOCES[self.v_genero.get()]).get(guardada) or opciones[0])

    def cargar_identidad(self):
        try:
            datos = leer_identidad()
        except sqlite3.Error as error:
            self.sistema(f"No pude leer la memoria: {error}")
            return
        for clave, var in self.v_id.items():
            var.set(datos.get(clave, ""))
        self.txt_proposito.delete("1.0", "end")
        self.txt_proposito.insert("1.0", datos.get("proposito", ""))
        self.mostrar_recuerdos()

    def guardar_identidad(self):
        fecha = self.v_id["fecha_creacion"].get().strip()
        if not re.match(r"^\d{4}-\d{2}-\d{2}$", fecha):
            messagebox.showwarning(NOMBRE, "Escribe la fecha como AAAA-MM-DD, por ejemplo 2026-12-05.")
            return
        datos = {clave: var.get().strip() for clave, var in self.v_id.items()}
        if not datos["nombre"]:
            messagebox.showwarning(NOMBRE, "Escribe un nombre.")
            return
        antes = leer_env()
        nombre_antes = antes.get("ASISTENTE_NOMBRE", "Luna")
        nuevos = {"ASISTENTE_NOMBRE": datos["nombre"][:24], "ASISTENTE_GENERO": self.v_genero.get(),
                  "ASISTENTE_VOZ": self.voz_elegida(self.v_genero.get(), self.v_voz.get())}
        # Al cambiar el nombre, su nombre dentro de Minecraft lo sigue siempre (antes se quedaba con el primero).
        # Si se quiere otro distinto, se cambia después en «Dónde jugar».
        if nombre_antes != datos["nombre"][:24]:
            nuevos["MC_BOT"] = nick_de(datos["nombre"][:24])
            self.v_nombre_bot.set(nuevos["MC_BOT"])
        guardar_env(nuevos)
        cambio = nombre_antes != datos["nombre"][:24] or antes.get("ASISTENTE_GENERO", "chica") != self.v_genero.get()
        datos["proposito"] = self.txt_proposito.get("1.0", "end").strip()
        try:
            guardar_identidad(datos)
        except sqlite3.Error as error:
            messagebox.showerror(NOMBRE, f"No pude guardar: {error}")
            return
        if self.componentes["cerebro"].vivo:
            self.enviar_ws("RECARGAR_IDENTIDAD")
        if not cambio:
            self.sistema("Identidad guardada.")
            return
        nuevo = datos["nombre"][:24]
        en_juego = "el de su cuenta de Microsoft" if self.cuenta() != "offline" else self.v_nombre_bot.get()
        self.sistema(f"Identidad guardada. En la charla ya se llama {nuevo}. Nombre dentro de Minecraft: {en_juego}.")
        encendida = any(c.vivo for c in self.componentes.values())
        pregunta = (f"Para que «{nuevo}» aparezca en todo el panel, al entrar a Minecraft, en la voz y en el orbe, hay que "
                    + ("detener el asistente y volver a abrir el panel" if encendida else "volver a abrir el panel")
                    + ". ¿Lo hago ahora?")
        if not messagebox.askyesno(nuevo, pregunta):
            self.sistema("El nombre nuevo saldrá en todas partes la próxima vez que abras el panel.")
            return
        if encendida:
            self.reiniciar_panel = self.cerrando = True
            self.detener()
        else:
            self.reabrir_panel()

    def reabrir_panel(self):
        """Cierra el panel y lo vuelve a abrir (para aplicar un nombre o género nuevo en todos los textos)."""
        entorno = {k: v for k, v in os.environ.items() if not k.startswith(("_PYI", "_MEIPASS"))}
        entorno["PYINSTALLER_RESET_ENVIRONMENT"] = "1"  # el .exe nuevo debe desempaquetarse aparte del que se cierra
        orden = [sys.executable] if EMPAQUETADO else [sys.executable, str(Path(__file__).resolve())]
        try:
            subprocess.Popen(orden, cwd=str(RAIZ), env=entorno, close_fds=True)
        except OSError as error:
            self.sistema(f"No pude volver a abrir el panel: {error}. Ábrelo tú.")
        self.raiz.destroy()

    def mostrar_recuerdos(self):
        try:
            n = contar_recuerdos()
        except sqlite3.Error:
            n = {}
        for clave, (lbl, texto) in self.lbl_recuerdos.items():
            lbl.configure(text=f"{n.get(clave, 0)} {texto}")

    def borrar_memoria(self):
        if not messagebox.askyesno(f"Borrar memoria de {NOMBRE}",
                                   f"{NOMBRE} olvidará todas las conversaciones, lo que ha aprendido, los resúmenes de las sesiones "
                                   f"y los lugares que conoce. Solo recordará quién es y quién {g('la', 'lo')} creó.\n\nNo se puede deshacer. ¿Seguro?"):
            return
        if self.componentes["cerebro"].vivo:
            self.enviar_ws("BORRAR_MEMORIA")  # la borra ella misma para no desincronizarse
            for viejo in CARPETA_BOT.glob("memoria_luna.json*"):
                viejo.unlink(missing_ok=True)
        else:
            try:
                borrar_memoria_db()
            except (sqlite3.Error, OSError) as error:
                messagebox.showerror(NOMBRE, f"No pude borrar la memoria: {error}")
                return
        self.sistema(f"Memoria de {NOMBRE} borrada. Conserva solo su identidad.")
        self.raiz.after(800, self.mostrar_recuerdos)

    def construir_cerebro(self, p):
        cab = self.cabecera_tarjeta(p, "Cerebro — Motor de decisiones", grande=True, descripcion=(
            "Registro interno de percepción del entorno, razonamiento de la IA y acciones enviadas a Minecraft."))
        acciones = tk.Frame(cab, bg=C.tarjeta)
        acciones.pack(side="right", anchor="n")
        registro = Registro(p, vacio=f"Aquí verás lo que {NOMBRE} percibe, piensa y hace cuando pulses «Iniciar».")
        Boton(acciones, "Limpiar", "delete_sweep", pequeno=True, comando=registro.vaciar).pack(side="right")
        self.chip_ia = Pildora(acciones, "IA · en espera", fondo=C.primario_cont, color=C.sobre_primario_cont, borde=None,
                               mono=True, redonda=False)
        self.chip_ia.pack(side="right", padx=(0, px(8)))
        self.kpi_cerebro = self.kpis(p, [("latencia", "Latencia promedio", C.secundario), ("acciones", "Acciones ejecutadas", C.texto),
                                         ("ia", "IA en uso", C.primario)])
        self.filtros(p, [("Todo", None), ("Percepción", "percepcion"), ("Razonamiento", "razonamiento"), ("Acciones", "accion"),
                         ("Errores", "error")], registro)
        registro.caja.pack(fill="both", expand=True)
        self.registros["cerebro"] = registro

    def construir_voz(self, p):
        cab = self.cabecera_tarjeta(p, "Voz y micrófono", grande=True, descripcion=(
            f"Reconocimiento de voz (Whisper) con la tecla V y síntesis de las respuestas (edge-tts) para {NOMBRE}."))
        acciones = tk.Frame(cab, bg=C.tarjeta)
        acciones.pack(side="right", anchor="n")
        Boton(acciones, "Probar voz", "volume_up", color_icono=C.secundario, pequeno=True, comando=lambda: self.probar_voz(
            leer_env().get("ASISTENTE_VOZ") or voz_por_defecto("chico" if ES_CHICO else "chica"), NOMBRE)).pack(side="right")
        Pildora(acciones, "Atajo: Tecla V", fondo=C.secundario_cont, color=C.sobre_secundario_cont, borde=None, mono=True,
                redonda=False).pack(side="right", padx=(0, px(8)))
        tarjetas = tk.Frame(p, bg=C.tarjeta)
        tarjetas.pack(fill="x", pady=(0, px(16)))
        tarjetas.columnconfigure((0, 1), weight=1, uniform="v")
        self.voz_info = {}
        for col, (clave, titulo, icono, color) in enumerate((("entrada", "Entrada de audio", "graphic_eq", C.secundario),
                                                             ("salida", "Salida de voz (TTS)", "record_voice_over", C.primario))):
            t = Caja(tarjetas, fondo=C.hundido, radio=8, relleno=16)
            t.grid(row=0, column=col, sticky="nsew", padx=(0, px(6)) if col == 0 else (px(6), 0))
            fila = tk.Frame(t.cuerpo, bg=C.hundido)
            fila.pack(fill="x", pady=(0, px(10)))
            self.etiqueta(fila, titulo, "titulo", C.texto).pack(side="left")
            self.icono(fila, icono, color).pack(side="right")
            linea1 = self.etiqueta(t.cuerpo, "", "mono_sm")
            linea1.pack(anchor="w", pady=(0, px(8)))
            fila2 = tk.Frame(t.cuerpo, bg=C.hundido)
            fila2.pack(fill="x")
            izquierda = self.etiqueta(fila2, "", "mono_sm")
            izquierda.pack(side="left")
            derecha = self.etiqueta(fila2, "", "mono_sm")
            derecha.pack(side="right")
            self.voz_info[clave] = (linea1, izquierda, derecha)
        self.pintar_voz()
        registro = Registro(p, vacio=f"Activa «Voz y micrófono» y pulsa «Iniciar». Luego mantén V para hablarle a {NOMBRE}.")
        registro.caja.pack(fill="both", expand=True)
        self.registros["voz"] = registro

    def pintar_voz(self):
        comp = self.componentes["voz"]
        env = leer_env()
        genero = "chico" if ES_CHICO else "chica"
        voz = dict(VOCES[genero]).get(env.get("ASISTENTE_VOZ", ""), VOCES[genero][0][1])
        entrada, salida = self.voz_info["entrada"], self.voz_info["salida"]
        entrada[0].configure(text="Micrófono predeterminado del sistema")
        entrada[1].configure(text=f"Estado: {comp.detalle or 'apagado'}")
        entrada[2].configure(text=f"{self.contadores['oidas']} frases oídas")
        salida[0].configure(text=voz)
        salida[1].configure(text="edge-tts · gratis")
        salida[2].configure(text=f"{self.contadores['dichas']} frases dichas")

    def construir_orbe(self, p):
        cab = self.cabecera_tarjeta(p, "Orbe", grande=True, descripcion=(
            f"Una luna con su anillo de estrellas que muestra cuándo {NOMBRE} escucha o habla, con lo que dice escrito debajo. "
            "Es una ventana que capturas para tu directo."))
        Boton(cab, "Probar orbe", "visibility", color_icono=C.primario, pequeno=True, comando=self.probar_orbe).pack(side="right", anchor="n")
        config = self.leer_orbe()
        zona = tk.Frame(p, bg=C.tarjeta)
        zona.pack(fill="x", pady=(0, px(14)))
        zona.columnconfigure((0, 1), weight=1, uniform="o")

        # Vista previa animada de la esfera de partículas (versión ligera de voice_orb.py).
        vista = Caja(zona, fondo=C.hundido, radio=8, relleno=14)
        vista.grid(row=0, column=0, sticky="nsew", padx=(0, px(8)))
        self.lienzo_orbe = tk.Canvas(vista.cuerpo, width=px(150), height=px(150), bg=C.hundido, highlightthickness=0)
        self.lienzo_orbe.pack(pady=(0, px(10)))
        estados = tk.Frame(vista.cuerpo, bg=C.hundido)
        estados.pack()
        self.chips_orbe = {}
        for clave, texto in (("NORMAL", "Reposo"), ("ESCUCHANDO", "Escucha"), ("HABLANDO", "Habla"), ("DESCONECTADO", "Conectando")):
            chip = Pildora(estados, texto, fondo=C.contenedor, color=C.tenue, borde=None, mono=True, redonda=False)
            chip.configure(cursor="hand2")
            chip.bind("<Button-1>", lambda _e, c=clave: self.ver_estado_orbe(c))
            chip.pack(side="left", padx=px(2))
            self.chips_orbe[clave] = chip
        self.preparar_vista_orbe()
        self.ver_estado_orbe("NORMAL")
        self.raiz.after(100, self.animar_orbe)

        controles = tk.Frame(zona, bg=C.tarjeta)
        controles.grid(row=0, column=1, sticky="nsew", padx=(px(8), 0))
        self.v_orbe = tk.BooleanVar(value=bool(config.get("activo", True)))
        self.v_orbe_globo = tk.BooleanVar(value=bool(config.get("globo", True)))
        Marca(controles, "Abrir el orbe al pulsar «Iniciar»", self.v_orbe, comando=self.guardar_orbe, fuente="cuerpo_sm").pack(anchor="w")
        Marca(controles, "Subtítulos debajo del orbe", self.v_orbe_globo, comando=self.guardar_orbe,
              fuente="cuerpo_sm").pack(anchor="w", pady=(px(4), px(10)))
        self.v_orbe_fondo = tk.StringVar(value=FONDOS_ORBE.get(config.get("fondo", "transparente"), FONDOS_ORBE["transparente"]))
        self.v_orbe_pos = tk.StringVar(value=self.posicion_orbe(config))
        tamanos = [f"{n} ({a} px)" for n, a in TAMANOS_ORBE.items()]
        self.v_orbe_tam = tk.StringVar(value=next((v for v in tamanos if v.startswith(config.get("tamano", "Mediano"))), tamanos[1]))
        for titulo, var, valores in (("Fondo", self.v_orbe_fondo, list(FONDOS_ORBE.values())),
                                     ("Posición en tu pantalla", self.v_orbe_pos, POSICIONES_ORBE), ("Tamaño", self.v_orbe_tam, tamanos)):
            self.etiqueta(controles, titulo).pack(anchor="w", pady=(0, px(4)))
            self.selector(controles, var, valores, al_elegir=self.guardar_orbe).pack(fill="x", pady=(0, px(8)))

        # Cómo ponerlo en el directo: capturando su ventana.
        directo = Caja(p, fondo=C.contenedor, radio=8, relleno=14)
        directo.pack(fill="x", pady=(0, px(14)))
        d = directo.cuerpo
        fila = tk.Frame(d, bg=C.contenedor)
        fila.pack(fill="x")
        self.icono(fila, "public", C.secundario, "ico_lg").pack(side="left", padx=(0, px(8)))
        self.etiqueta(fila, "Para el directo (TikTok LIVE Studio u OBS)", "titulo", C.texto).pack(side="left")
        pasos = self.etiqueta(d, (
            f"1. Pulsa «Iniciar» (o «Probar orbe») para abrir la ventana del orbe.   "
            f"2. En LIVE Studio u OBS añade «Captura de ventana» y elige «{NOMBRE} Orbe».   "
            "3. Colócala donde quieras en tu escena. Si el fondo transparente sale negro o vacío en tu programa, elige «Oscuro», o «Verde» "
            "y el filtro «Chroma key». El orbe tiene que seguir abierto (puedes moverlo a un rincón o a otro monitor) y nunca le quita "
            "el foco a Minecraft."))
        pasos.pack(anchor="w", fill="x", pady=(px(8), 0))
        d.bind("<Configure>", lambda e: pasos.configure(wraplength=max(200, e.width)), add="+")

        registro = Registro(p, vacio="El orbe se abre al pulsar «Iniciar» (o «Probar orbe»).")
        registro.caja.pack(fill="both", expand=True)
        self.registros["orbe"] = registro

    def ver_estado_orbe(self, estado):
        self.vista_estado = estado
        for clave, chip in self.chips_orbe.items():
            activo = clave == estado
            chip.poner(fondo=C.alto if activo else C.contenedor, color=C.primario if activo else C.tenue)

    def preparar_vista_orbe(self):
        """Granos del anillo y cráteres fijos (mismo diseño que voice_orb.py, dibujado con el lienzo de Tk)."""
        import random
        azar = random.Random(7)
        self.vista_polvo = [(azar.uniform(0, 2 * math.pi), azar.gauss(1, 0.06), azar.uniform(0.7, 1.6), azar.uniform(0.45, 1.0),
                             azar.uniform(0, 2 * math.pi)) for _ in range(110)]
        self.vista_crateres = [(-0.35, -0.25, 0.28), (0.30, 0.10, 0.22), (0.05, 0.48, 0.18), (-0.15, 0.20, 0.12), (0.45, -0.40, 0.14)]
        self.animacion = {"t": 0.0, "giro": 0.0, "nivel": 0.0, "fase": 0.0, "ondas": [], "proxima": 0.0}

    def animar_orbe(self):
        """Vista previa: la luna con su anillo; escucha en cian, habla soltando ondas y, al conectar, recorre sus fases."""
        if self.pagina_actual == "orbe" and self.lienzo_orbe.winfo_ismapped():
            a, dt, estado = self.animacion, 1 / 30, self.vista_estado
            a["t"] += dt
            t = a["t"]
            meta = {"ESCUCHANDO": 0.4 + 0.32 * (0.5 - 0.5 * math.cos(t * 17)),
                    "HABLANDO": 0.3 + 0.35 * (0.5 - 0.5 * math.cos(t * 12.4))}.get(estado, 0.0)
            a["nivel"] += (meta - a["nivel"]) * (1 - math.exp(-(14 if meta > a["nivel"] else 4) * dt))
            nivel = a["nivel"]
            a["giro"] += dt * {"NORMAL": 0.35, "ESCUCHANDO": 1.0, "HABLANDO": 0.6, "DESCONECTADO": 0.15}[estado] * (1 + 0.8 * nivel)
            a["fase"] = a["fase"] + dt * 0.9 if estado == "DESCONECTADO" else 0.0
            lienzo = self.lienzo_orbe
            lado = int(lienzo.cget("width"))
            c, R = lado / 2, lado * 0.20
            fondo = C.hundido
            halo = "#7BD0FF" if estado == "ESCUCHANDO" else "#C7BFFF"
            brillo = 0.55 if estado == "DESCONECTADO" else 1.0
            lienzo.delete("all")
            # Halo
            for k in range(7, 0, -1):
                r = R + k * lado * 0.018
                fuerza = (0.4 if estado == "NORMAL" else 0.7 if estado == "ESCUCHANDO" else 0.6 if estado == "HABLANDO" else 0.2)
                lienzo.create_oval(c - r, c - r, c + r, c + r, outline="", fill=mezclar(fondo, halo, fuerza * (8 - k) / 8 * 0.35 * (0.8 + 0.6 * nivel)))
            # Ondas de voz
            if estado == "HABLANDO" and nivel > 0.45 and t >= a["proxima"]:
                a["ondas"].append(R * 1.05)
                a["proxima"] = t + 0.32
            vivas = []
            for r in a["ondas"]:
                r += dt * 0.16 * lado
                if r < lado * 0.49 and estado == "HABLANDO":
                    vivas.append(r)
                    lienzo.create_oval(c - r, c - r, c + r, c + r, outline=mezclar(fondo, halo, 0.6 * (1 - (r - R) / (lado * 0.49 - R))))
            a["ondas"] = vivas

            # Anillo: se calculan los granos y se dibujan primero los de detrás de la luna.
            granos = []
            radio_anillo = R * 1.95 * (0.35 / 0.40 if estado == "ESCUCHANDO" else 1.0)
            ci, si = math.cos(-0.38), math.sin(-0.38)
            for angulo0, radio_rel, tamano, brillo_g, fase in self.vista_polvo:
                ang = angulo0 + a["giro"]
                r = radio_anillo * radio_rel
                if estado == "ESCUCHANDO":
                    r *= 1 + 0.07 * (0.3 + nivel) * math.sin(3 * ang - t * 5 + fase)
                ex, ey = math.cos(ang) * r, math.sin(ang) * r * 0.30
                x, y = c + ex * ci - ey * si, c + ex * si + ey * ci
                delante = math.sin(ang) > 0
                mezcla = 0.5 + 0.5 * math.sin(ang + fase)
                color = mezclar(mezclar("#7BD0FF", "#C7BFFF", mezcla), fondo, 1 - brillo_g * (0.55 + 0.45 * delante) * brillo)
                granos.append((delante, x, y, tamano * (0.8 + 0.4 * delante) * ESCALA, color))
            for delante, x, y, d, color in granos:
                if not delante:
                    lienzo.create_oval(x - d, y - d, x + d, y + d, outline="", fill=color)

            # Luna: cara oscura, parte iluminada (semicírculo + elipse, según la fase) y cráteres.
            clara = mezclar("#ECE8FF", fondo, 1 - 0.95 * brillo)
            oscura = mezclar("#3a3460", fondo, 0.3)
            lienzo.create_oval(c - R, c - R, c + R, c + R, fill=oscura, outline="")
            k = math.cos(0.75 + a["fase"])  # 1 = llena, -1 = nueva
            lado_luz = 1 if math.sin(0.75 + a["fase"]) >= 0 else -1
            lienzo.create_arc(c - R, c - R, c + R, c + R, start=-90 if lado_luz > 0 else 90, extent=180, fill=clara, outline="",
                              style="pieslice")
            elipse = abs(k) * R
            lienzo.create_oval(c - elipse, c - R, c + elipse, c + R, fill=clara if k > 0 else oscura, outline="")
            for cx, cy, cr in self.vista_crateres:
                x, y, r = c + cx * R, c + cy * R, cr * R
                lienzo.create_oval(x - r, y - r, x + r, y + r, fill=mezclar(clara, oscura, 0.28), outline="")
            for delante, x, y, d, color in granos:
                if delante:
                    lienzo.create_oval(x - d, y - d, x + d, y + d, outline="", fill=color)
        self.raiz.after(33, self.animar_orbe)

    def leer_orbe(self):
        try:
            return json.loads(ARCHIVO_ORBE.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return {"x": None, "y": None, "tamano": "Mediano", "globo": True, "fondo": "transparente", "activo": True}

    def coordenadas_orbe(self, posicion, tamano):
        lado = TAMANOS_ORBE.get(tamano, 200) * ESCALA
        ancho, alto = round(lado * ORBE_ANCHO), round(lado * ORBE_ALTO)
        pantalla_x, pantalla_y = self.raiz.winfo_screenwidth(), self.raiz.winfo_screenheight()
        derecha, abajo = pantalla_x - ancho - 40, pantalla_y - alto - 80
        return {"Esquina inferior derecha": (derecha, abajo), "Esquina inferior izquierda": (40, abajo),
                "Esquina superior derecha": (derecha, 40), "Esquina superior izquierda": (40, 40)}.get(posicion)

    def posicion_orbe(self, config):
        x, y = config.get("x"), config.get("y")
        for posicion in POSICIONES_ORBE[1:]:
            if (x, y) == self.coordenadas_orbe(posicion, config.get("tamano", "Mediano")):
                return posicion
        return POSICIONES_ORBE[0]

    def guardar_orbe(self):
        config = self.leer_orbe()
        tamano = self.v_orbe_tam.get().split(" (")[0]
        fondo = next((k for k, v in FONDOS_ORBE.items() if v == self.v_orbe_fondo.get()), "transparente")
        config.update({"tamano": tamano, "globo": self.v_orbe_globo.get(), "fondo": fondo, "activo": self.v_orbe.get()})
        config.pop("en_pantalla", None)
        coordenadas = self.coordenadas_orbe(self.v_orbe_pos.get(), tamano)
        if coordenadas:
            config["x"], config["y"] = coordenadas
        try:
            ARCHIVO_ORBE.write_text(json.dumps(config, indent=2, ensure_ascii=False), encoding="utf-8")
        except OSError as error:
            self.registros["orbe"].agregar("Orbe", f"No pude guardar: {error}", error=True)
            return
        self.registros["orbe"].agregar("Orbe", f"Guardado: {'se abre' if config['activo'] else 'no se abre'} al iniciar, "
                                               f"fondo {fondo}, {self.v_orbe_pos.get().lower()}, {tamano.lower()}, "
                                               f"subtítulos {'sí' if config['globo'] else 'no'}.", C.primario)
        if self.componentes["orbe"].vivo:
            self.probar_orbe()  # se reabre con la configuración nueva

    def probar_orbe(self):
        comp = self.componentes["orbe"]
        if comp.vivo:
            matar_arbol(comp.proceso.pid)
            try:
                comp.proceso.wait(timeout=5)
            except subprocess.TimeoutExpired:
                pass
        self.lanzar("orbe", [python_consola(), "voice_orb.py"], CARPETA_VOZ)
        self.registros["orbe"].agregar("Estado", f"Orbe abierto: captura la ventana «{NOMBRE} Orbe» en tu programa de directo.", C.tenue)
        self.raiz.after(3000, lambda: self.componentes["orbe"].vivo and self.cambiar_estado("orbe", "listo", "en pantalla"))

    def construir_tiktok(self, p):
        cab = self.cabecera_tarjeta(p, "TikTok Live", grande=True, descripcion=(
            "Lectura en vivo de comentarios «!ia», regalos, espectadores y nuevos seguidores de tu directo."))
        self.chip_tiktok = Pildora(cab, "@—", fondo=C.secundario_cont, color=C.sobre_secundario_cont, borde=None, mono=True, redonda=False)
        self.chip_tiktok.pack(side="right", anchor="n")
        fila = tk.Frame(p, bg=C.tarjeta)
        fila.pack(fill="x", pady=(0, px(14)))
        textos = tk.Frame(fila, bg=C.tarjeta)
        textos.pack(side="left", fill="x", expand=True)
        self.etiqueta(textos, "Tiempo entre respuestas a «!ia»", "cuerpo_sm", C.texto).pack(anchor="w")
        self.etiqueta(textos, "Más tiempo = responde menos comentarios y la cuota de Gemini dura más. Con mucho chat: 20-30 s.",
                      color=C.contorno).pack(anchor="w")
        espera = leer_env().get("TIKTOK_COOLDOWN_S", "10")
        self.v_espera_tt = tk.StringVar(value=f"{espera} s" if f"{espera} s" in ESPERAS_TIKTOK else "10 s")
        self.selector(fila, self.v_espera_tt, ESPERAS_TIKTOK, ancho=8, mono=True,
                      al_elegir=self.aplicar_espera_tiktok).pack(side="right")
        self.kpi_tiktok = self.kpis(p, [("espectadores", "Espectadores", C.texto), ("comentarios", "Comentarios leídos", C.secundario),
                                        ("regalos", "Regalos procesados", C.primario)])
        registro = Registro(p, vacio="Marca «Conectar TikTok Live (directo)» en Configuración y pulsa «Iniciar». "
                                     "También puedes ensayar desde «Conversación» sin estar en vivo.")
        self.filtros(p, [("Todos", None), ("Chat", "chat"), ("Regalos", "regalo"), ("Seguidores", "seguidor")], registro)
        registro.caja.pack(fill="both", expand=True)
        self.registros["tiktok"] = registro

    def enviar_ws(self, mensaje, al_fallar=None):
        def enviar():
            try:
                from websockets.sync.client import connect
                with connect(URI_BOT, open_timeout=3) as ws:
                    ws.send(mensaje)
            except Exception as error:  # el cerebro puede estar reiniciándose
                self.cola.put(("llamar", lambda: self.sistema(al_fallar or f"No pude avisar al cerebro: {error}")))
        threading.Thread(target=enviar, daemon=True).start()

    # ---------------------------------------------------------- columna derecha
    def construir_estadisticas(self, padre):
        tarjeta = Caja(padre)
        tarjeta.pack(fill="x")
        t = tarjeta.cuerpo
        cab = self.cabecera_tarjeta(t, "Consumo", "monitoring")
        cab.pack_configure(pady=(0, px(2)))
        self.etiqueta(t, "CPU = % del procesador entero").pack(anchor="w", pady=(0, px(12)))
        self.filas_stats = {}
        nombres = [("cerebro", "Cerebro"), ("voz", "Voz"), ("orbe", "Orbe"), ("tiktok", "TikTok"), ("luna", f"{NOMBRE} en total"),
                   ("minecraft", "Minecraft"), ("sistema", "Todo el PC")]
        for clave, nombre in nombres:
            if clave == "luna":
                tk.Frame(t, bg=C.borde, height=1).pack(fill="x", pady=(px(2), px(10)))
            fila = tk.Frame(t, bg=C.tarjeta)
            fila.pack(fill="x")
            estilo, color = ("etiqueta", C.primario) if clave == "luna" else ("etiqueta", C.secundario) if clave == "sistema" else ("cuerpo_sm", C.texto)
            self.etiqueta(fila, nombre, estilo, color).pack(side="left")
            valor = self.etiqueta(fila, "apagado", "mono_sm")
            valor.pack(side="right")
            barra = Barra(t, alto=8 if clave == "sistema" else 6)
            barra.pack(fill="x", pady=(px(4), px(12)))
            self.filas_stats[clave] = (valor, barra)
        pie = tk.Frame(t, bg=C.tarjeta)
        pie.pack(fill="x")
        self.lbl_ia = self.etiqueta(pie, "IA: —", "mono_sm")
        self.lbl_ia.pack(side="left")
        self.lbl_req = self.etiqueta(pie, "0 req/m", "mono_sm")
        self.lbl_req.pack(side="right")

    def construir_skin(self, padre):
        tarjeta = Caja(padre)
        tarjeta.pack(fill="x", pady=(px(16), 0))
        t = tarjeta.cuerpo
        cab = self.cabecera_tarjeta(t, f"Skin de {NOMBRE}")
        self.insignia_skin = Pildora(cab, "—", punto=C.contorno)
        self.insignia_skin.pack(side="right")
        vista = Caja(t, fondo=C.hundido, radio=8, relleno=12)
        vista.pack(fill="x", pady=(0, px(12)))
        self.lienzo_skin = tk.Canvas(vista.cuerpo, width=px(56), height=px(118), bg=C.hundido, highlightthickness=0)
        self.lienzo_skin.pack(side="left", padx=(0, px(12)))
        info = tk.Frame(vista.cuerpo, bg=C.hundido)
        info.pack(side="left", fill="x", expand=True)
        self.nombre_bot = leer_env().get("MC_BOT") or nick_de(NOMBRE)
        modelo, _base = skin_luna.modelo_por_nombre(self.nombre_bot)
        self.skin_fina = modelo == "slim"
        self.etiqueta(info, f"Modelo de «{self.nombre_bot}»:").pack(anchor="w")
        self.etiqueta(info, "brazos finos (Alex)" if self.skin_fina else "brazos anchos (Steve)", "titulo", C.texto).pack(anchor="w", pady=(px(2), 0))
        self.lbl_skin = self.etiqueta(info, "", color=C.secundario, wraplength=px(150))
        self.lbl_skin.pack(anchor="w", pady=(px(4), 0))
        self.v_skin = tk.StringVar(value=leer_env().get("LUNA_SKIN", ""))
        self.campo(t, "PNG, URL del PNG o jugador premium", self.v_skin, mono=True)
        botones = tk.Frame(t, bg=C.tarjeta)
        botones.pack(fill="x")
        botones.columnconfigure((0, 1), weight=1, uniform="s")
        Boton(botones, "Elegir PNG", "folder_open", color_icono=C.primario, comando=self.elegir_png, lleno=True).grid(
            row=0, column=0, sticky="we", padx=(0, px(4)))
        self.btn_skin = Boton(botones, "Aplicar skin", variante="primario", comando=self.aplicar_skin, lleno=True)
        self.btn_skin.grid(row=0, column=1, sticky="we", padx=(px(4), 0))
        self.mostrar_skin_guardada()

    # ----------------------------------------------------------------- skin
    def estado_skin(self, texto, insignia, tipo):
        self.lbl_skin.configure(text=texto)
        colores = {"ok": (C.exito, C.exito_cont, C.sobre_exito_cont), "aviso": (C.aviso, C.aviso_cont, C.sobre_aviso_cont),
                   "nada": (C.contorno, C.alto, C.tenue), "error": (C.peligro, C.peligro_cont, C.sobre_peligro_cont)}[tipo]
        self.insignia_skin.poner(insignia, punto=colores[0], fondo=colores[1], color=colores[2], borde="" if tipo != "nada" else C.borde)

    def mostrar_skin_guardada(self):
        if SKIN_GUARDADA.exists():
            try:
                self.pintar_skin(skin_luna.normalizar(skin_luna.Image.open(SKIN_GUARDADA)))
                if skin_luna.pack_activo():
                    self.estado_skin("Activa en el juego", "Activa", "ok")
                else:
                    self.estado_skin("Pack creado; actívalo en Minecraft", "Pendiente", "aviso")
                return
            except (OSError, ValueError):
                pass
        self.pintar_skin_defecto()
        self.estado_skin("Sin skin propia: usa la de por defecto", "Por defecto", "nada")

    def pintar_skin_defecto(self):
        """La Luna en pixel art de la plantilla, mientras no haya skin propia."""
        lado = max(4, round(4 * ESCALA))
        self.lienzo_skin.configure(width=14 * lado, height=24 * lado)
        self.lienzo_skin.delete("all")
        for x, y, w, h, color in ((3, 0, 8, 8, "#B8B2FF"), (4, 3, 2, 2, "#FFFFFF"), (8, 3, 2, 2, "#FFFFFF"), (3, 8, 8, 8, "#F2B8D4"),
                                  (5, 10, 4, 4, "#FDE68A"), (7, 11, 2, 2, "#F2B8D4"), (1, 8, 2, 8, "#A7C7FF"), (11, 8, 2, 8, "#A7C7FF"),
                                  (3, 16, 4, 8, "#C499D9"), (7, 16, 4, 8, "#B388EB")):
            self.lienzo_skin.create_rectangle(x * lado, y * lado, (x + w) * lado, (y + h) * lado, fill=color, outline="")

    def pintar_skin(self, img):
        vista = skin_luna.vista_frontal(img, self.skin_fina, escala=max(3, round(3.5 * ESCALA)))
        self.foto_skin = ImageTk.PhotoImage(vista)
        self.lienzo_skin.configure(width=vista.width, height=vista.height)
        self.lienzo_skin.delete("all")
        self.lienzo_skin.create_image(vista.width // 2, vista.height // 2, image=self.foto_skin)

    def elegir_png(self):
        ruta = filedialog.askopenfilename(title=f"Skin de {NOMBRE}", filetypes=[("Skin de Minecraft", "*.png")])
        if ruta:
            self.v_skin.set(ruta)
            self.aplicar_skin()

    def aplicar_skin(self):
        origen = self.v_skin.get().strip()
        self.btn_skin.estado(False)
        self.estado_skin("Cargando skin…", "Cargando", "aviso")

        def trabajo():
            try:
                img = skin_luna.obtener_skin(origen)
                SKIN_GUARDADA.parent.mkdir(exist_ok=True)
                img.save(SKIN_GUARDADA)
                pack, activado = skin_luna.aplicar_skin(img, ICONO.with_suffix(".png") if ICONO else None)
                aviso = ""
                if skin_luna.skin_es_fina(img) != self.skin_fina:
                    aviso = (" Ojo: esta skin es de brazos " + ("finos" if skin_luna.skin_es_fina(img) else "anchos") +
                             f" y {NOMBRE} usa brazos " + ("finos" if self.skin_fina else "anchos") + ": los brazos pueden verse raros.")
                guardar_env({"LUNA_SKIN": origen})
                self.cola.put(("llamar", lambda: self.skin_lista(img, activado, aviso)))
            except Exception as error:  # descarga, formato, permisos...
                self.cola.put(("llamar", lambda: self.skin_fallida(error)))

        threading.Thread(target=trabajo, daemon=True).start()

    def skin_lista(self, img, activado, aviso):
        self.btn_skin.estado(True)
        self.pintar_skin(img)
        if activado:
            self.estado_skin("Lista: se verá al abrir Minecraft", "Lista", "ok")
            self.sistema(f"Skin de {NOMBRE} aplicada y activada. Se verá la próxima vez que abras Minecraft." + aviso)
        elif skin_luna.pack_activo():
            self.estado_skin("Lista: pulsa F3+T en el juego", "Activa", "ok")
            self.sistema(f"Skin de {NOMBRE} actualizada. En Minecraft pulsa F3+T para recargar las texturas." + aviso)
        else:
            self.estado_skin("Actívala en Minecraft (mira la conversación)", "Pendiente", "aviso")
            self.sistema("Skin lista. Como Minecraft está abierto, actívala una sola vez: Opciones → Paquetes de recursos → "
                         "pasa «LunaAI_Skin» a la derecha → Hecho." + aviso)

    def skin_fallida(self, error):
        self.btn_skin.estado(True)
        self.estado_skin("No se pudo aplicar", "Error", "error")
        self.sistema(f"No pude poner la skin: {error}")

    # ---------------------------------------------------------- configuración
    def cargar_config(self):
        env = leer_env()
        self.v_jugador.set(env.get("MC_JUGADOR", ""))
        self.v_puerto.set(env.get("MC_PUERTO", ""))
        self.v_groq.set(env.get("GROQ_API_KEY", ""))
        self.v_groq2.set(env.get("GROQ_API_KEY_2", ""))
        self.v_gemini.set(env.get("GEMINI_API_KEY", ""))
        self.v_gemini2.set(env.get("GEMINI_API_KEY_2", ""))
        self.v_usuario_tt.set(env.get("TIKTOK_USUARIO", ""))
        self.v_servidor.set(env.get("MC_SERVIDOR", ""))
        self.v_donde.set("servidor" if env.get("MC_SERVIDOR", "") else "lan")
        self.v_cuenta.set(CUENTAS.get(env.get("MC_CUENTA", "offline"), CUENTAS["offline"]))
        self.v_nombre_bot.set(env.get("MC_BOT", "") or nick_de(NOMBRE))
        self.v_version.set(env.get("MC_VERSION", "") if env.get("MC_VERSION", "") in VERSIONES else VERSIONES[0])
        self.v_chat.set(MODOS_CHAT.get(env.get("MC_CHAT", "publico"), MODOS_CHAT["publico"]))
        self.chip_tiktok.poner(f"@{env.get('TIKTOK_USUARIO', '') or '—'}")
        self.actualizar_puerto()
        self.actualizar_donde()
        self.actualizar_tiktok()

    def guardar_config(self, avisar=True):
        guardar_env({
            "MC_JUGADOR": self.v_jugador.get().strip(),
            "GROQ_API_KEY": self.v_groq.get().strip(),
            "GROQ_API_KEY_2": self.v_groq2.get().strip(),
            "GEMINI_API_KEY": self.v_gemini.get().strip(),
            "GEMINI_API_KEY_2": self.v_gemini2.get().strip(),
            "TIKTOK_USUARIO": self.v_usuario_tt.get().strip().lstrip("@"),
            **({"MC_PUERTO": self.v_puerto.get().strip()} if self.v_puerto.get().strip() else {}),
            **self.ajustes_juego(),
        })
        self.chip_tiktok.poner(f"@{self.v_usuario_tt.get().strip().lstrip('@') or '—'}")
        if avisar:
            self.sistema("Configuración guardada en .env")

    def actualizar_puerto(self):
        servidor = getattr(self, "v_donde", None) is not None and self.v_donde.get() == "servidor"
        self.e_puerto.estado(not (self.v_auto.get() or servidor))

    def actualizar_tiktok(self):
        self.e_tiktok.estado(self.v_tiktok.get())

    # ----------------------------------------------------------- arranque
    def entorno(self):
        env = dict(os.environ)
        for k in list(env):
            if k.startswith("MC_") or k in ("GROQ_API_KEY", "GROQ_API_KEY_2", "GEMINI_API_KEY", "GEMINI_API_KEY_2", "TIKTOK_USUARIO"):
                del env[k]  # manda lo que diga el panel, no variables viejas del sistema
        env.update({
            "MC_JUGADOR": self.v_jugador.get().strip(),
            "GROQ_API_KEY": self.v_groq.get().strip(),
            "GROQ_API_KEY_2": self.v_groq2.get().strip(),
            "GEMINI_API_KEY": self.v_gemini.get().strip(),
            "GEMINI_API_KEY_2": self.v_gemini2.get().strip(),
            "TIKTOK_USUARIO": self.v_usuario_tt.get().strip().lstrip("@"),
            **self.ajustes_juego(),
            "PYTHONIOENCODING": "utf-8",
            "PYTHONUNBUFFERED": "1",
        })
        return env

    def lanzar(self, clave, orden, carpeta, con_entrada=False):
        comp = self.componentes[clave]
        try:
            comp.proceso = subprocess.Popen(
                orden, cwd=carpeta, env=self.entorno(), creationflags=SIN_VENTANA,
                stdin=subprocess.PIPE if con_entrada else subprocess.DEVNULL,
                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding="utf-8", errors="replace", bufsize=1,
            )
        except OSError as error:
            self.cambiar_estado(clave, "error", "no arranca")
            self.sistema(f"No pude arrancar {comp.nombre}: {error}")
            return
        self.cambiar_estado(clave, "arrancando", "arrancando…")
        threading.Thread(target=self.leer_salida, args=(comp, comp.proceso), daemon=True).start()

    def iniciar(self):
        if not self.v_jugador.get().strip():
            messagebox.showwarning(NOMBRE, f"Escribe tu nick de Minecraft para que {NOMBRE} sepa a quién seguir.")
            return
        if self.v_tiktok.get() and not self.v_usuario_tt.get().strip():
            messagebox.showwarning(NOMBRE, "Escribe tu usuario de TikTok o desmarca TikTok Live.")
            return
        sueltos = procesos_sueltos()
        if sueltos:
            if not messagebox.askyesno(NOMBRE, f"Ya hay partes de {NOMBRE} abiertas fuera del panel. ¿Las cierro para empezar de cero?"):
                return
            for p in sueltos:
                matar_arbol(p.pid)
            time.sleep(1)
        node = str(NODE_INCLUIDO) if NODE_INCLUIDO.exists() else shutil.which("node")
        if not node:
            messagebox.showerror(NOMBRE, "No encuentro Node.js. Reinstala el programa o instala Node 22.12 o superior.")
            return
        self.guardar_config(avisar=False)
        if self.v_donde.get() == "servidor" and not self.v_servidor.get().strip():
            messagebox.showwarning(NOMBRE, "Escribe la dirección del servidor en la pestaña «Dónde jugar», o elige tu mundo LAN.")
            return
        self.sistema(f"Arrancando a {NOMBRE}…")
        lan_manual = self.v_donde.get() == "lan" and not self.v_auto.get() and self.v_puerto.get().strip().isdigit()
        puerto = [self.v_puerto.get().strip()] if lan_manual else []
        self.lanzar("cerebro", [node, "--disable-warning=ExperimentalWarning", "bot.js", *puerto], CARPETA_BOT, con_entrada=True)
        python = python_consola()

        # Las demás partes esperan a que el cerebro abra su puerto (lo reintentan solas, pero así arrancan más limpias).
        def resto():
            if not self.componentes["cerebro"].vivo:
                return
            if self.v_voz_activa.get():
                self.lanzar("voz", [python, "sentidos.py"], CARPETA_VOZ)
            if self.v_orbe.get() and not self.componentes["orbe"].vivo:
                self.lanzar("orbe", [python, "voice_orb.py"], CARPETA_VOZ)
                # El orbe no escribe nada: si sigue vivo a los 3 s, está en pantalla.
                self.raiz.after(3000, lambda: self.componentes["orbe"].vivo and self.cambiar_estado("orbe", "listo", "en pantalla"))
            if self.v_tiktok.get():
                self.lanzar("tiktok", [python, "tiktok_luna.py", self.v_usuario_tt.get().strip().lstrip("@")], CARPETA_VOZ)
        self.raiz.after(2500, resto)
        self.btn_iniciar.estado(False)
        self.btn_detener.estado(True)
        self.insignia.poner("Arrancando…", punto=C.aviso, fondo=C.alto, color=C.sobre_aviso_cont, borde=C.borde)
        self.lbl_modo.configure(text="Arrancando")

    def detener(self):
        self.sistema(f"Deteniendo a {NOMBRE} (guardando el resumen de la sesión)…")
        self.btn_detener.estado(False)
        self.deteniendo = True
        threading.Thread(target=self.hilo_detener, daemon=True).start()

    def hilo_detener(self):
        for clave in ("tiktok", "orbe", "voz"):
            comp = self.componentes[clave]
            if comp.vivo:
                matar_arbol(comp.proceso.pid)
        cerebro = self.componentes["cerebro"]
        if cerebro.vivo:
            try:
                cerebro.proceso.stdin.write("salir\n")
                cerebro.proceso.stdin.flush()
                cerebro.proceso.wait(timeout=12)
            except (OSError, subprocess.TimeoutExpired, ValueError):
                matar_arbol(cerebro.proceso.pid)
        self.cola.put(("detenido", None))

    # ------------------------------------------------------------ salida
    def leer_salida(self, comp, proceso):
        for linea in proceso.stdout:
            self.cola.put(("linea", (comp.clave, linea.rstrip("\n"))))
        codigo = proceso.wait()
        self.cola.put(("fin", (comp.clave, codigo)))

    def procesar_cola(self):
        try:
            for _ in range(300):
                tipo, dato = self.cola.get_nowait()
                if tipo == "linea":
                    self.al_recibir_linea(*dato)
                elif tipo == "fin":
                    clave, codigo = dato
                    normal = codigo == 0 or self.cerrando or self.deteniendo or clave == "orbe"
                    self.cambiar_estado(clave, "apagado" if normal else "error", "apagado" if normal else f"se cerró ({codigo})")
                    self.revisar_general()
                elif tipo == "stats":
                    self.mostrar_stats(dato)
                elif tipo == "llamar":
                    dato()
                elif tipo == "detenido":
                    self.deteniendo = False
                    self.btn_iniciar.estado(True)
                    self.btn_detener.estado(False)
                    self.insignia.poner(g("Apagada", "Apagado"), punto=C.contorno, fondo=C.alto, color=C.tenue, borde=C.borde)
                    self.lbl_pista.configure(text="Pulsa «Iniciar» arriba para conectar la sesión en vivo.")
                    self.lbl_modo.configure(text="Modo espera")
                    self.sistema(f"{NOMBRE} {g('detenida', 'detenido')}.")
                    if self.cerrando:
                        if self.reiniciar_panel:
                            self.reabrir_panel()
                        else:
                            self.raiz.destroy()
                        return
        except queue.Empty:
            pass
        self.raiz.after(100, self.procesar_cola)

    def al_recibir_linea(self, clave, linea):
        m = re.match(r"^\[([^\]]+)\]\s*(.*)$", linea)
        etiqueta, mensaje = (m.group(1), m.group(2)) if m else ("Log", linea)
        error = bool(PATRON_ERROR.search(linea)) or (not m and bool(re.match(r"\s+at |\w*Error\b", linea)))
        if clave == "cerebro":
            categoria = ("razonamiento" if etiqueta in RAZONAMIENTO else "percepcion" if etiqueta in PERCEPCION else "accion")
            self.registros["cerebro"].agregar(etiqueta, mensaje, color_etiqueta(etiqueta), categoria, error=error)
            self.interpretar_cerebro(linea)
        elif clave == "voz":
            nombre = {"Tú": "STT", "Oído": "STT", "Luna": "TTS", "Voz": "TTS"}.get(etiqueta, etiqueta)
            self.registros["voz"].agregar(nombre, mensaje, color_etiqueta(etiqueta), error=error)
            if "[Oído] Cargando" in linea:
                self.cambiar_estado("voz", "arrancando", "cargando Whisper…")
            elif "[Luna] Conectada" in linea:
                self.cambiar_estado("voz", "listo", "pulsa V para hablar")
            elif "Sin conexión" in linea:
                self.cambiar_estado("voz", "esperando", "esperando al cerebro")
            elif etiqueta == "Tú":
                self.contadores["oidas"] += 1
            elif etiqueta == "Luna" and not re.search(r"Conectada|Sin conexión|apagados", mensaje):
                self.contadores["dichas"] += 1
            self.pintar_voz()
        elif clave == "orbe":
            self.registros["orbe"].agregar(etiqueta, mensaje, color_etiqueta(etiqueta), error=error)
            self.cambiar_estado("orbe", "listo", "en pantalla")
        elif clave == "tiktok":
            self.al_recibir_tiktok(etiqueta, mensaje, error)

    def al_recibir_tiktok(self, etiqueta, mensaje, error):
        registro = self.registros["tiktok"]
        espectadores = re.match(r"Espectadores: (\d+)", mensaje)
        regalo = re.match(r"(.+?) envió (\d+)x (.+)", mensaje)
        if espectadores:
            self.kpi_tiktok["espectadores"].configure(text=espectadores.group(1))
            return
        if regalo:
            self.contadores["regalos"] += 1
            registro.agregar("Regalo", mensaje, C.primario, "regalo")
        elif "te empezó a seguir" in mensaje:
            registro.agregar("Seguidor", mensaje, C.exito, "seguidor")
        elif etiqueta == "TikTok" and not error and re.match(r"[^:]{1,40}: ", mensaje):
            self.contadores["comentarios"] += 1
            registro.agregar("Chat", mensaje, C.secundario, "chat")
        else:
            registro.agregar(etiqueta, mensaje, C.tenue, tenue=True, error=error)
        self.kpi_tiktok["comentarios"].configure(text=str(self.contadores["comentarios"]))
        self.kpi_tiktok["regalos"].configure(text=str(self.contadores["regalos"]))
        if "Conectado al directo" in mensaje:
            self.cambiar_estado("tiktok", "listo", "en directo")
        elif "no está en directo" in mensaje:
            self.cambiar_estado("tiktok", "esperando", "esperando el directo")
        elif "Conectado con bot.js" in mensaje and self.componentes["tiktok"].estado == "arrancando":
            self.cambiar_estado("tiktok", "esperando", "buscando el directo")

    def interpretar_cerebro(self, linea):
        m = re.match(r"^\[(\w+)\]\s*(.*)$", linea)
        if not m:
            return
        etiqueta, resto = m.groups()
        if etiqueta == "Jugador":
            self.charla(self.v_jugador.get().strip() or "Tú", resto, "tu")
        elif etiqueta == "Luna":
            self.charla(NOMBRE, resto, "luna")
        elif etiqueta == "TikTok":
            self.charla("TikTok", resto, "tiktok")
        elif etiqueta in ("Plan", "Agente"):
            if etiqueta == "Plan":
                self.contadores["acciones"] += 1
                self.kpi_cerebro["acciones"].configure(text=str(self.contadores["acciones"]))
            if self.mostrar_acciones.get():
                self.charla("acción", resto, "accion")
        elif etiqueta == "Cuenta":
            self.pedir_inicio_sesion(resto)
        elif etiqueta == "IA":
            self.al_usar_ia(resto)
        elif etiqueta == "WS" and "Escuchando" in resto:
            self.cambiar_estado("cerebro", "esperando", "buscando la partida LAN")
        elif etiqueta == "Minecraft":
            puerto = re.search(r"(?:puerto|localhost:)\s*(\d+)", resto)
            if "Conectando" in resto:
                self.cambiar_estado("cerebro", "esperando", f"conectando :{puerto.group(1) if puerto else '?'}")
            elif "está en el mundo" in resto:
                self.cambiar_estado("cerebro", "listo", "en el mundo" + (f" :{self.ultimo_puerto}" if getattr(self, "ultimo_puerto", None) else ""))
                self.sistema(f"{NOMBRE} ha entrado en el mundo.")
            elif "Desconectada" in resto:
                self.cambiar_estado("cerebro", "esperando", "reconectando…")
            elif "No hay ningún mundo" in resto:
                self.cambiar_estado("cerebro", "esperando", "abre el mundo en LAN")
            if puerto:
                self.ultimo_puerto = puerto.group(1)
        self.revisar_general()

    def al_usar_ia(self, resto):
        """[IA] accion -> groq120 (744 ms): latencia, proveedor y peticiones por minuto."""
        m = re.match(r"(\w+) -> (\w+) \((\d+) ms\)", resto)
        if not m:
            self.lbl_ia.configure(text=f"IA: {resto[:60]}")
            return
        ruta, proveedor, ms = m.group(1), m.group(2), int(m.group(3))
        nombre = NOMBRES_IA.get(proveedor, proveedor)
        self.latencias.append(ms)
        ahora = time.time()
        self.peticiones.append(ahora)
        while self.peticiones and ahora - self.peticiones[0] > 60:
            self.peticiones.popleft()
        self.kpi_cerebro["latencia"].configure(text=f"{round(sum(self.latencias) / len(self.latencias))} ms")
        self.kpi_cerebro["ia"].configure(text=nombre)
        respaldo = proveedor.endswith("_2") or proveedor.startswith("gemma")
        self.chip_ia.poner(f"{nombre} · {'respaldo' if respaldo else 'principal'}")
        self.lbl_ia.configure(text=f"IA: {nombre} ({ruta})")
        quedan = re.search(r"quedan (\d+)/(\d+)", resto)
        self.lbl_req.configure(text=f"{len(self.peticiones)} req/m" + (f" · quedan {quedan.group(1)}" if quedan else ""),
                               fg=C.aviso if quedan and int(quedan.group(1)) < 15 else C.tenue)

    # ---------------------------------------------------------------- envío
    def enviar_mensaje(self):
        texto = self.v_mensaje.get().strip()
        if not texto:
            return
        if not self.componentes["cerebro"].vivo:
            self.sistema(f"Inicia a {NOMBRE} para poder hablarle.")
            return
        self.v_mensaje.set("")
        if self.v_como_tiktok.get():
            datos = {"usuario": self.v_espectador.get().strip() or "espectador_prueba",
                     "texto": re.sub(r"^\s*!ia\b[\s,:]*", "", texto, flags=re.I)}
            self.enviar_ws("TIKTOK:" + json.dumps(datos, ensure_ascii=False), "No pude enviar el comentario de prueba.")
        else:
            self.enviar_ws(f"VOZ:{texto}", "No pude enviar el mensaje (¿el cerebro se está reiniciando?).")

    def simular_regalo(self):
        if not self.componentes["cerebro"].vivo:
            self.sistema(f"Inicia a {NOMBRE} para ensayar un regalo.")
            return
        datos = {"usuario": self.v_espectador.get().strip() or "espectador_prueba", "regalo": "Rosa", "cantidad": 5}
        self.enviar_ws("REGALO:" + json.dumps(datos, ensure_ascii=False), "No pude enviar el regalo de prueba.")

    # -------------------------------------------------------- estadísticas
    def hilo_estadisticas(self):
        nucleos = psutil.cpu_count() or 1
        ram_total = psutil.virtual_memory().total
        cache = {}

        def medir(procesos):
            cpu = ram = 0.0
            for p in procesos:
                try:
                    vivo = cache.setdefault(p.pid, p)
                    cpu += vivo.cpu_percent(None) / nucleos
                    ram += vivo.memory_info().rss
                except psutil.Error:
                    cache.pop(p.pid, None)
            return cpu, ram

        psutil.cpu_percent(None)
        while True:
            time.sleep(2)
            datos = {}
            total_cpu = total_ram = 0.0
            for clave, comp in self.componentes.items():
                if comp.vivo:
                    try:
                        cpu, ram = medir(arbol(psutil.Process(comp.proceso.pid)))
                    except psutil.Error:
                        cpu, ram = 0.0, 0.0
                    datos[clave] = (cpu, ram)
                    total_cpu += cpu
                    total_ram += ram
                else:
                    datos[clave] = None
            datos["luna"] = (total_cpu, total_ram) if any(datos.values()) else None
            java = [p for p in psutil.process_iter(["name"]) if (p.info["name"] or "").lower() in ("javaw.exe", "java.exe")]
            datos["minecraft"] = medir(java) if java else None
            memoria = psutil.virtual_memory()
            datos["sistema"] = (psutil.cpu_percent(None), memoria.total - memoria.available)
            datos["_ram_total"] = ram_total
            self.cola.put(("stats", datos))

    def mostrar_stats(self, datos):
        ram_total = datos["_ram_total"]
        for clave, (valor, barra) in self.filas_stats.items():
            medida = datos.get(clave)
            if not medida:
                valor.configure(text="apagado")
                barra.valor(0)
                continue
            cpu, ram = medida
            gb = ram / 1024 ** 3
            texto_ram = f"{gb:.1f} GB" if gb >= 1 else f"{ram / 1024 ** 2:.0f} MB"
            # Corto para que quepa junto al nombre en la columna de 292 px.
            valor.configure(text=f"CPU {cpu:.0f}% · {texto_ram}" + (f" ({100 * ram / ram_total:.0f}%)" if clave == "sistema" else ""))
            barra.valor(min(100, cpu))

    # --------------------------------------------------------------- textos
    def anadir(self, widget, texto, *etiquetas):
        abajo = widget.yview()[1] > 0.98
        widget.configure(state="normal")
        widget.insert("end", texto, etiquetas)
        if int(widget.index("end-1c").split(".")[0]) > 3000:
            widget.delete("1.0", "500.0")
        widget.configure(state="disabled")
        if abajo:
            widget.see("end")

    def vaciar(self, widget):
        widget.configure(state="normal")
        widget.delete("1.0", "end")
        widget.configure(state="disabled")

    def charla(self, quien, texto, etiqueta):
        w = self.txt_charla
        hora = time.strftime("%H:%M:%S")
        if etiqueta == "accion":
            self.anadir(w, f"{hora}  ", "hora", "accion")
            self.anadir(w, ic("directions_run") or "⚙", "accion_ico")
            self.anadir(w, f"  Acción: {texto}\n", "accion")
            return
        self.anadir(w, f"{hora}\t", "hora")
        self.anadir(w, f"{quien}\n", etiqueta, "nombre")
        self.anadir(w, f"{texto}\n", "cuerpo")

    def pedir_inicio_sesion(self, texto):
        m = re.search(r"(https?://\S+).*?c[oó]digo (\S+)", texto)
        if not m:
            return
        url, codigo = m.groups()
        self.raiz.clipboard_clear()
        self.raiz.clipboard_append(codigo)
        self.sistema(f"Inicia sesión con la cuenta de {NOMBRE}: {url}  (código {codigo}, ya copiado)")
        if messagebox.askokcancel(f"Cuenta de {NOMBRE}", f"Para conectar la cuenta de Minecraft de {NOMBRE}:\n\n"
                                  f"1. Abre {url}\n2. Escribe el código:  {codigo}  (ya está copiado)\n"
                                  f"3. Inicia sesión con la cuenta de {NOMBRE} (no con la tuya).\n\n¿Abro la página ahora?"):
            webbrowser.open(url)

    def sistema(self, texto):
        self.anadir(self.txt_charla, time.strftime("%H:%M:%S") + f"\t— {texto}\n", "sistema")

    def cambiar_estado(self, clave, estado, detalle):
        comp = self.componentes[clave]
        comp.estado, comp.detalle = estado, detalle
        punto, etiqueta = self.puntos[clave]
        punto.itemconfigure("p", fill=ESTADOS[estado])
        etiqueta.configure(text=detalle)
        if clave == "voz":
            self.pintar_voz()

    def revisar_general(self):
        if not any(c.vivo for c in self.componentes.values()):
            return
        cerebro = self.componentes["cerebro"]
        if cerebro.estado == "listo":
            self.insignia.poner(f"{NOMBRE} está jugando", punto=C.exito, fondo=C.exito_cont, color=C.sobre_exito_cont, borde="")
            self.lbl_pista.configure(text=f"Escríbele abajo, o en el chat del juego empezando por «!» o con su nombre.")
            self.lbl_modo.configure(text="En vivo")
        elif cerebro.vivo:
            self.insignia.poner(cerebro.detalle.capitalize() or "Arrancando…", punto=C.aviso, fondo=C.alto, color=C.sobre_aviso_cont, borde=C.borde)
            self.lbl_pista.configure(text="Conectando con Minecraft: abre tu mundo y pulsa Esc → Abrir en LAN.")
            self.lbl_modo.configure(text="Conectando")
        else:
            self.insignia.poner("El cerebro se cerró", punto=C.peligro, fondo=C.peligro_cont, color=C.sobre_peligro_cont, borde="")
            self.lbl_modo.configure(text="Error")

    # ---------------------------------------------------------------- cierre
    def al_cerrar(self):
        if any(c.vivo for c in self.componentes.values()):
            if not messagebox.askyesno(NOMBRE, f"{NOMBRE} sigue en marcha. ¿{g('La', 'Lo')} detengo y cierro el panel?"):
                return
            self.cerrando = True
            self.detener()
        else:
            self.raiz.destroy()

    def ejecutar(self):
        self.raiz.mainloop()


if __name__ == "__main__":
    if sys.platform == "win32":
        try:
            import ctypes
            ctypes.windll.shcore.SetProcessDpiAwareness(1)
            # Para que la barra de tareas muestre el icono de Luna y no el de Python.
            ctypes.windll.shell32.SetCurrentProcessExplicitAppUserModelID("LunaAI.Panel")
        except (AttributeError, OSError):
            pass
    panel = Panel()
    if "--iniciar" in sys.argv:  # para un acceso directo que arranca a Luna sin pulsar nada
        panel.raiz.after(800, panel.iniciar)
    panel.ejecutar()
