"""Luna AI - Panel de control.

Configura, arranca y detiene todas las partes de Luna, muestra la conversación en directo
y lo que consume cada parte. Se abre con iniciar_luna.bat o con:  pyw -3.13 panel_luna.py
"""

import json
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
import webbrowser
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
CARPETA_BOT = RAIZ / "bot-minecraft"
CARPETA_VOZ = RAIZ / "sentidos-voz"
ARCHIVO_ENV = RAIZ / ".env"
# En el instalador, Node y Python van incluidos aquí; si no existen, se usan los del sistema.
NODE_INCLUIDO = RAIZ / "runtime" / "node" / "node.exe"
PYTHON_INCLUIDO = RAIZ / "runtime" / "python" / "python.exe"
ARCHIVO_DB = CARPETA_BOT / "memoria_luna.db"
URI_BOT = "ws://localhost:8080"
SIN_VENTANA = subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0

# Colores (tema oscuro)
FONDO = "#0f1117"
PANEL = "#171a23"
BORDE = "#262b38"
TEXTO = "#e7e9f0"
TENUE = "#8a90a2"
ACENTO = "#a78bfa"
VERDE = "#34d399"
AMARILLO = "#fbbf24"
ROJO = "#f87171"
GRIS = "#4b5263"
COLOR_TU = "#60a5fa"
COLOR_LUNA = "#f0abfc"
COLOR_TIKTOK = "#fb923c"

ESTADOS = {"apagado": GRIS, "arrancando": AMARILLO, "esperando": AMARILLO, "listo": VERDE, "error": ROJO}


# --------------------------------------------------------------------- .env
# Versiones que Luna puede usar: las de mineflayer desde la 1.13 (antes, los bloques tenían otros nombres).
VERSIONES = ["Automática", "26.1", "1.21.11", "1.21.9", "1.21.8", "1.21.6", "1.21.5", "1.21.4", "1.21.3", "1.21.1",
             "1.20.6", "1.20.4", "1.20.2", "1.20.1", "1.19.4", "1.19.3", "1.19.2", "1.19", "1.18.2", "1.17.1", "1.16.5",
             "1.15.2", "1.14.4", "1.13.2"]
CUENTAS = {"offline": "Sin cuenta (servidor no premium)", "microsoft": "Cuenta Microsoft (servidor premium)"}
MODOS_CHAT = {"publico": "Escribe en el chat de todos", "susurro": "Solo me escribe a mí (/msg)", "silencio": "No escribe (solo voz y orbe)"}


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


# ------------------------------------------------------------------ panel
class Panel:
    def __init__(self):
        self.raiz = tk.Tk()
        self.raiz.title("Luna AI - Panel de control")
        self.raiz.geometry("1260x820")
        self.raiz.minsize(1080, 760)
        self.raiz.configure(bg=FONDO)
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
        self.deteniendo = False
        self.mostrar_acciones = tk.BooleanVar(value=True)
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
        e.configure(".", background=FONDO, foreground=TEXTO, fieldbackground=PANEL, bordercolor=BORDE, font=("Segoe UI", 10))
        e.configure("Panel.TFrame", background=PANEL)
        e.configure("Panel.TLabel", background=PANEL, foreground=TEXTO)
        e.configure("Tenue.TLabel", background=PANEL, foreground=TENUE, font=("Segoe UI", 9))
        e.configure("Titulo.TLabel", background=PANEL, foreground=ACENTO, font=("Segoe UI Semibold", 11))
        e.configure("Cabecera.TLabel", background=FONDO, foreground=TEXTO, font=("Segoe UI Semibold", 16))
        e.configure("TCheckbutton", background=PANEL, foreground=TEXTO)
        e.map("TCheckbutton", background=[("active", PANEL)])
        e.configure("TEntry", fieldbackground="#1f2330", foreground=TEXTO, insertcolor=TEXTO, padding=5)
        e.configure("TRadiobutton", background=PANEL, foreground=TEXTO)
        e.map("TRadiobutton", background=[("active", PANEL)])
        e.configure("TCombobox", fieldbackground="#1f2330", background="#2a3042", foreground=TEXTO, arrowcolor=TEXTO, padding=4)
        e.map("TCombobox",
              fieldbackground=[("disabled", PANEL), ("readonly", "#1f2330")],
              foreground=[("disabled", GRIS), ("readonly", TEXTO)],
              selectbackground=[("readonly", "#1f2330")], selectforeground=[("readonly", TEXTO)],
              arrowcolor=[("disabled", GRIS)])
        e.map("TEntry", fieldbackground=[("disabled", PANEL)], foreground=[("disabled", GRIS)])
        self.raiz.option_add("*TCombobox*Listbox.background", "#1f2330")
        self.raiz.option_add("*TCombobox*Listbox.foreground", TEXTO)
        self.raiz.option_add("*TCombobox*Listbox.selectBackground", "#3a4260")
        e.configure("TButton", background="#262b38", foreground=TEXTO, padding=(10, 6), borderwidth=0)
        e.map("TButton", background=[("active", "#323849"), ("disabled", "#1c1f29")], foreground=[("disabled", GRIS)])
        e.configure("Iniciar.TButton", background="#15803d", font=("Segoe UI Semibold", 10))
        e.map("Iniciar.TButton", background=[("active", "#16a34a"), ("disabled", "#1c1f29")])
        e.configure("Detener.TButton", background="#b91c1c", font=("Segoe UI Semibold", 10))
        e.map("Detener.TButton", background=[("active", "#dc2626"), ("disabled", "#1c1f29")])
        e.configure("TNotebook", background=FONDO, borderwidth=0)
        e.configure("TNotebook.Tab", background=PANEL, foreground=TENUE, padding=(12, 6))
        e.map("TNotebook.Tab", background=[("selected", "#232838")], foreground=[("selected", TEXTO)])
        e.configure("Vertical.TScrollbar", background="#2a2f3d", troughcolor="#12151d", bordercolor="#12151d", arrowcolor=TENUE, lightcolor="#2a2f3d", darkcolor="#2a2f3d")
        e.map("Vertical.TScrollbar", background=[("active", "#3a4152")])
        e.configure("Horizontal.TProgressbar", thickness=5, troughcolor="#1f2330", background=ACENTO, bordercolor=PANEL, lightcolor=ACENTO, darkcolor=ACENTO)

    def tarjeta(self, padre, titulo):
        marco = ttk.Frame(padre, style="Panel.TFrame", padding=12)
        ttk.Label(marco, text=titulo, style="Titulo.TLabel").pack(anchor="w", pady=(0, 8))
        return marco

    # ------------------------------------------------------------ bienvenida
    def necesita_bienvenida(self):
        env = leer_env()
        return not env.get("MC_JUGADOR") or not (env.get("GROQ_API_KEY") or env.get("GEMINI_API_KEY"))

    def bienvenida(self):
        """Primera vez: nombre, chica o chico, voz, nick de Minecraft y clave de Groq."""
        env = leer_env()
        self.raiz.withdraw()
        v = tk.Toplevel(self.raiz, bg=PANEL)
        v.title("Bienvenida - crea tu asistente")
        v.resizable(False, False)
        if ICONO:
            try:
                v.iconbitmap(str(ICONO))
            except tk.TclError:
                pass
        caja = ttk.Frame(v, style="Panel.TFrame", padding=22)
        caja.pack(fill="both", expand=True)
        ttk.Label(caja, text="Crea tu asistente para Minecraft", style="Cabecera.TLabel").pack(anchor="w")
        ttk.Label(caja, text="Lo puedes cambiar después en la pestaña «Identidad».", style="Tenue.TLabel").pack(anchor="w", pady=(0, 14))

        nombre = tk.StringVar(value=env.get("ASISTENTE_NOMBRE", "") or "Luna")
        genero = tk.StringVar(value="chico" if env.get("ASISTENTE_GENERO", "").lower() == "chico" else "chica")
        voz = tk.StringVar()
        jugador = tk.StringVar(value=env.get("MC_JUGADOR", ""))
        clave = tk.StringVar(value=env.get("GROQ_API_KEY", ""))

        self.campo(caja, "¿Cómo se llama?", nombre)
        ttk.Label(caja, text="Es…", style="Tenue.TLabel").pack(anchor="w")
        fila = ttk.Frame(caja, style="Panel.TFrame")
        fila.pack(fill="x", pady=(2, 8))
        ttk.Label(caja, text="Su voz", style="Tenue.TLabel").pack(anchor="w")
        fila_voz = ttk.Frame(caja, style="Panel.TFrame")
        fila_voz.pack(fill="x", pady=(2, 8))
        combo = ttk.Combobox(fila_voz, textvariable=voz, state="readonly", width=34)
        combo.pack(side="left", fill="x", expand=True)

        def poner_voces(_e=None):
            opciones = [texto for _, texto in VOCES[genero.get()]]
            combo.configure(values=opciones)
            guardada = dict(VOCES[genero.get()]).get(env.get("ASISTENTE_VOZ", ""))
            voz.set(guardada or opciones[0])

        for valor, texto in (("chica", "Una chica"), ("chico", "Un chico")):
            ttk.Radiobutton(fila, text=texto, value=valor, variable=genero, command=poner_voces).pack(side="left", padx=(0, 16))
        ttk.Button(fila_voz, text="🔊 Probar", command=lambda: self.probar_voz(self.voz_elegida(genero.get(), voz.get()),
                                                                             nombre.get())).pack(side="left", padx=(6, 0))
        poner_voces()

        self.campo(caja, "Tu nick de Minecraft (a quién sigue y obedece)", jugador)
        self.campo(caja, "Tu clave de Groq (gratis)", clave, oculto=True)
        enlace = tk.Label(caja, text="¿No tienes? Consíguela gratis en console.groq.com/keys →", bg=PANEL, fg=COLOR_LUNA,
                          cursor="hand2", font=("Segoe UI", 9, "underline"))
        enlace.pack(anchor="w", pady=(0, 14))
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

        ttk.Button(caja, text="Empezar", style="Iniciar.TButton", command=listo).pack(fill="x")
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
        cabecera = tk.Frame(self.raiz, bg=FONDO)
        cabecera.pack(fill="x", padx=16, pady=(12, 6))
        ttk.Label(cabecera, text=f"🌙  {NOMBRE}", style="Cabecera.TLabel").pack(side="left")
        self.btn_detener = ttk.Button(cabecera, text="■  Detener", style="Detener.TButton", command=self.detener, state="disabled")
        self.btn_detener.pack(side="right")
        self.btn_iniciar = ttk.Button(cabecera, text="▶  Iniciar", style="Iniciar.TButton", command=self.iniciar)
        self.btn_iniciar.pack(side="right", padx=8)
        self.lbl_general = tk.Label(cabecera, text="Apagada", bg=FONDO, fg=TENUE, font=("Segoe UI", 10))
        self.lbl_general.pack(side="right", padx=16)

        cuerpo = tk.Frame(self.raiz, bg=FONDO)
        cuerpo.pack(fill="both", expand=True, padx=16, pady=(0, 14))
        cuerpo.columnconfigure(1, weight=1)
        cuerpo.rowconfigure(0, weight=1)

        izquierda = tk.Frame(cuerpo, bg=FONDO, width=300)
        izquierda.grid(row=0, column=0, sticky="ns", padx=(0, 12))
        self.construir_config(izquierda)
        self.construir_estados(izquierda)

        self.construir_centro(cuerpo)

        derecha = tk.Frame(cuerpo, bg=FONDO, width=270)
        derecha.grid(row=0, column=2, sticky="ns", padx=(12, 0))
        self.construir_estadisticas(derecha)

    def campo(self, padre, etiqueta, variable, oculto=False):
        ttk.Label(padre, text=etiqueta, style="Tenue.TLabel").pack(anchor="w")
        fila = ttk.Frame(padre, style="Panel.TFrame")
        fila.pack(fill="x", pady=(2, 8))
        entrada = ttk.Entry(fila, textvariable=variable, show="•" if oculto else "")
        entrada.pack(side="left", fill="x", expand=True)
        if oculto:
            def alternar():
                entrada.configure(show="" if entrada.cget("show") else "•")
            ttk.Button(fila, text="👁", width=3, command=alternar).pack(side="left", padx=(4, 0))
        return entrada

    def construir_config(self, padre):
        t = self.tarjeta(padre, "Configuración")
        t.pack(fill="x")
        self.v_jugador = tk.StringVar()
        self.v_auto = tk.BooleanVar(value=True)
        self.v_puerto = tk.StringVar()
        self.v_groq = tk.StringVar()
        self.v_groq2 = tk.StringVar()
        self.v_gemini = tk.StringVar()
        self.v_voz = tk.BooleanVar(value=True)
        self.v_orbe = tk.BooleanVar(value=True)
        self.v_tiktok = tk.BooleanVar(value=False)
        self.v_usuario_tt = tk.StringVar()

        self.campo(t, "Tu nick en Minecraft", self.v_jugador)
        ttk.Label(t, text="Puerto LAN", style="Tenue.TLabel").pack(anchor="w")
        fila = ttk.Frame(t, style="Panel.TFrame")
        fila.pack(fill="x", pady=(2, 8))
        ttk.Checkbutton(fila, text="Automático", variable=self.v_auto, command=self.actualizar_puerto).pack(side="left")
        self.e_puerto = ttk.Entry(fila, textvariable=self.v_puerto, width=8)
        self.e_puerto.pack(side="right")
        self.campo(t, "Clave de Groq (principal: habla y acciones)", self.v_groq, oculto=True)
        self.campo(t, "Clave de Groq 2 (otra cuenta, de respaldo)", self.v_groq2, oculto=True)
        self.campo(t, "Clave de Gemini (respaldo)", self.v_gemini, oculto=True)

        ttk.Checkbutton(t, text="Voz y micrófono (tecla V)", variable=self.v_voz).pack(anchor="w", pady=1)
        ttk.Checkbutton(t, text="Orbe en pantalla", variable=self.v_orbe).pack(anchor="w", pady=1)
        ttk.Checkbutton(t, text="Conectar TikTok Live (directo)", variable=self.v_tiktok, command=self.actualizar_tiktok).pack(anchor="w", pady=(1, 4))
        self.e_tiktok = self.campo(t, "Usuario de TikTok (sin @)", self.v_usuario_tt)
        ttk.Button(t, text="Guardar configuración", command=self.guardar_config).pack(fill="x", pady=(4, 0))

    def construir_estados(self, padre):
        t = self.tarjeta(padre, "Estado")
        t.pack(fill="x", pady=(12, 0))
        self.puntos = {}
        for comp in self.componentes.values():
            fila = ttk.Frame(t, style="Panel.TFrame")
            fila.pack(fill="x", pady=3)
            punto = tk.Canvas(fila, width=12, height=12, bg=PANEL, highlightthickness=0)
            punto.create_oval(2, 2, 11, 11, fill=GRIS, outline="", tags="p")
            punto.pack(side="left", padx=(0, 8))
            ttk.Label(fila, text=comp.nombre, style="Panel.TLabel").pack(side="left")
            detalle = ttk.Label(fila, text="apagado", style="Tenue.TLabel")
            detalle.pack(side="right")
            self.puntos[comp.clave] = (punto, detalle)

    def construir_centro(self, padre):
        self.libreta = ttk.Notebook(padre)
        self.libreta.grid(row=0, column=1, sticky="nsew")

        charla = tk.Frame(self.libreta, bg=PANEL)
        self.libreta.add(charla, text="  Conversación  ")
        barra = tk.Frame(charla, bg=PANEL)
        barra.pack(fill="x", padx=10, pady=(8, 0))
        ttk.Checkbutton(barra, text="Mostrar acciones", variable=self.mostrar_acciones).pack(side="left")
        ttk.Button(barra, text="Limpiar", command=lambda: self.vaciar(self.txt_charla)).pack(side="right")
        self.txt_charla = self.area_texto(charla, fuente=("Segoe UI", 11))
        for etiqueta, color in (("tu", COLOR_TU), ("luna", COLOR_LUNA), ("tiktok", COLOR_TIKTOK), ("accion", TENUE), ("sistema", GRIS)):
            self.txt_charla.tag_configure(etiqueta, foreground=color)
        self.txt_charla.tag_configure("nombre", font=("Segoe UI Semibold", 11))
        self.txt_charla.tag_configure("hora", foreground=GRIS, font=("Segoe UI", 8))
        self.txt_charla.tag_configure("accion", font=("Segoe UI", 9))

        envio = tk.Frame(charla, bg=PANEL)
        envio.pack(fill="x", padx=10, pady=(0, 10))
        self.v_mensaje = tk.StringVar()
        entrada = ttk.Entry(envio, textvariable=self.v_mensaje)
        entrada.pack(side="left", fill="x", expand=True)
        entrada.bind("<Return>", lambda _e: self.enviar_mensaje())
        ttk.Button(envio, text=f"Enviar a {NOMBRE}", command=self.enviar_mensaje).pack(side="left", padx=(8, 0))
        # Ensayo del directo: el mensaje llega como un comentario "!ia" de TikTok (con su cola y su disculpa).
        ensayo = tk.Frame(charla, bg=PANEL)
        ensayo.pack(fill="x", padx=10, pady=(0, 10))
        self.v_como_tiktok = tk.BooleanVar(value=False)
        ttk.Checkbutton(ensayo, text="Como espectador de TikTok (ensayo del directo)", variable=self.v_como_tiktok).pack(side="left")
        self.v_espectador = tk.StringVar(value="espectador_prueba")
        ttk.Entry(ensayo, textvariable=self.v_espectador, width=18).pack(side="left", padx=(8, 0))
        ttk.Button(ensayo, text="🎁 Simular regalo", command=self.simular_regalo).pack(side="right")

        self.construir_donde()
        self.construir_memoria()

        self.registros = {}
        for comp in self.componentes.values():
            marco = tk.Frame(self.libreta, bg=PANEL)
            self.libreta.add(marco, text=f"  {comp.nombre.split(' ')[0]}  ")
            self.registros[comp.clave] = self.area_texto(marco, fuente=("Consolas", 9))

    def construir_donde(self):
        marco = tk.Frame(self.libreta, bg=PANEL)
        self.libreta.add(marco, text="  Dónde jugar  ")
        caja = ttk.Frame(marco, style="Panel.TFrame", padding=16)
        caja.pack(fill="both", expand=True)
        self.v_donde = tk.StringVar(value="lan")
        self.v_servidor = tk.StringVar()
        self.v_cuenta = tk.StringVar(value=CUENTAS["offline"])
        self.v_nombre_bot = tk.StringVar(value=nick_de(NOMBRE))
        self.v_version = tk.StringVar(value=VERSIONES[0])
        self.v_chat = tk.StringVar(value=MODOS_CHAT["publico"])

        ttk.Label(caja, text=f"¿Dónde juega {NOMBRE}?", style="Titulo.TLabel").pack(anchor="w")
        ttk.Radiobutton(caja, text="En mi mundo abierto en LAN (el puerto se detecta solo)", value="lan",
                        variable=self.v_donde, command=self.actualizar_donde).pack(anchor="w", pady=(6, 1))
        ttk.Radiobutton(caja, text="En un servidor (de amigos o propio)", value="servidor",
                        variable=self.v_donde, command=self.actualizar_donde).pack(anchor="w", pady=(1, 8))

        self.marco_servidor = ttk.Frame(caja, style="Panel.TFrame")
        self.marco_servidor.pack(fill="x")
        self.campo(self.marco_servidor, "Dirección del servidor (ej.: play.amigos.net o 123.45.67.89:25570)", self.v_servidor)
        ttk.Label(self.marco_servidor, text=f"Cuenta de {NOMBRE}", style="Tenue.TLabel").pack(anchor="w")
        combo = ttk.Combobox(self.marco_servidor, textvariable=self.v_cuenta, values=list(CUENTAS.values()), state="readonly")
        combo.pack(fill="x", pady=(2, 2))
        combo.bind("<<ComboboxSelected>>", lambda _e: self.actualizar_donde())
        self.lbl_cuenta = ttk.Label(self.marco_servidor, style="Tenue.TLabel", wraplength=620, justify="left")
        self.lbl_cuenta.pack(anchor="w", pady=(0, 8))
        self.e_nombre_bot = self.campo(self.marco_servidor, f"Nombre de {NOMBRE} en el juego (sin cuenta)", self.v_nombre_bot)

        ttk.Label(caja, text="Versión de Minecraft", style="Tenue.TLabel").pack(anchor="w", pady=(6, 0))
        ttk.Combobox(caja, textvariable=self.v_version, values=VERSIONES, state="readonly", width=16).pack(anchor="w", pady=(2, 8))
        ttk.Label(caja, text="Chat del juego", style="Tenue.TLabel").pack(anchor="w")
        ttk.Combobox(caja, textvariable=self.v_chat, values=list(MODOS_CHAT.values()), state="readonly").pack(fill="x", pady=(2, 8))
        ttk.Label(caja, style="Tenue.TLabel", wraplength=640, justify="left", text=(
            "Solo tú (tu nick de Minecraft) puedes darle órdenes: el resto de jugadores del servidor no la controla. "
            "Ojo: los servidores públicos grandes (Hypixel, minijuegos…) prohíben los bots y pueden banearla. "
            "Úsala en servidores propios o de amigos que lo permitan.")).pack(anchor="w", pady=(4, 8))
        ttk.Button(caja, text="Guardar", command=self.guardar_config).pack(anchor="w")

    def actualizar_donde(self):
        en_servidor = self.v_donde.get() == "servidor"
        estado = "normal" if en_servidor else "disabled"
        for hijo in self.marco_servidor.winfo_children():
            if isinstance(hijo, ttk.Frame):
                for nieto in hijo.winfo_children():
                    nieto.configure(state=estado)
            elif isinstance(hijo, ttk.Combobox):
                hijo.configure(state="readonly" if en_servidor else "disabled")
        microsoft = self.cuenta() == "microsoft"
        if microsoft:
            self.e_nombre_bot.configure(state="disabled")
        self.lbl_cuenta.configure(text=(
            f"{NOMBRE} necesita su propia cuenta de Minecraft comprada (no puede ser la tuya, porque no se puede entrar dos veces). "
            "La primera vez el panel te mostrará un código para iniciar sesión en microsoft.com/link."
            if microsoft else
            "Para servidores no premium (online-mode=false) y tu mundo LAN. Los servidores premium la rechazarán."))
        if hasattr(self, "e_puerto"):
            self.e_puerto.configure(state="disabled" if en_servidor or self.v_auto.get() else "normal")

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

    def construir_memoria(self):
        marco = tk.Frame(self.libreta, bg=PANEL)
        self.libreta.add(marco, text="  Identidad y memoria  ")
        caja = ttk.Frame(marco, style="Panel.TFrame", padding=16)
        caja.pack(fill="both", expand=True)

        ttk.Label(caja, text=f"Quién es {NOMBRE}", style="Titulo.TLabel").pack(anchor="w")
        ttk.Label(caja, text=f"Esto lo sabe siempre y nunca se borra. Responde con ello si le preguntan quién es o quién {g('la', 'lo')} creó.",
                  style="Tenue.TLabel").pack(anchor="w", pady=(0, 10))
        self.v_id = {clave: tk.StringVar() for clave in ("nombre", "creador", "fecha_creacion")}
        rejilla = ttk.Frame(caja, style="Panel.TFrame")
        rejilla.pack(fill="x")
        for col, (clave, texto) in enumerate((("nombre", "Nombre"), ("creador", "Creador"), ("fecha_creacion", "Fecha de creación (AAAA-MM-DD)"))):
            ttk.Label(rejilla, text=texto, style="Tenue.TLabel").grid(row=0, column=col, sticky="w", padx=(0, 10))
            ttk.Entry(rejilla, textvariable=self.v_id[clave], width=22).grid(row=1, column=col, sticky="we", padx=(0, 10))
            rejilla.columnconfigure(col, weight=1)
        env = leer_env()
        self.v_genero = tk.StringVar(value="chico" if ES_CHICO else "chica")
        self.v_voz = tk.StringVar()
        fila_gv = ttk.Frame(caja, style="Panel.TFrame")
        fila_gv.pack(fill="x", pady=(10, 0))
        for valor, texto in (("chica", "Chica"), ("chico", "Chico")):
            ttk.Radiobutton(fila_gv, text=texto, value=valor, variable=self.v_genero,
                            command=self.poner_voces).pack(side="left", padx=(0, 12))
        ttk.Label(fila_gv, text="Voz", style="Tenue.TLabel").pack(side="left", padx=(12, 6))
        self.combo_voz = ttk.Combobox(fila_gv, textvariable=self.v_voz, state="readonly", width=32)
        self.combo_voz.pack(side="left")
        ttk.Button(fila_gv, text="🔊 Probar", command=lambda: self.probar_voz(
            self.voz_elegida(self.v_genero.get(), self.v_voz.get()), self.v_id["nombre"].get())).pack(side="left", padx=6)
        self.poner_voces(env.get("ASISTENTE_VOZ", ""))
        ttk.Label(caja, text="Propósito (para qué existe)", style="Tenue.TLabel").pack(anchor="w", pady=(10, 2))
        self.txt_proposito = tk.Text(caja, height=4, bg="#1f2330", fg=TEXTO, insertbackground=TEXTO, relief="flat",
                                     wrap="word", font=("Segoe UI", 10), padx=8, pady=6)
        self.txt_proposito.pack(fill="x")
        ttk.Button(caja, text="Guardar identidad", command=self.guardar_identidad).pack(anchor="e", pady=(8, 0))

        ttk.Separator(caja).pack(fill="x", pady=16)
        ttk.Label(caja, text="Lo que ha aprendido", style="Titulo.TLabel").pack(anchor="w")
        self.lbl_recuerdos = ttk.Label(caja, text="", style="Panel.TLabel", justify="left")
        self.lbl_recuerdos.pack(anchor="w", pady=(4, 10))
        fila = ttk.Frame(caja, style="Panel.TFrame")
        fila.pack(fill="x")
        ttk.Button(fila, text=f"🗑  Borrar memoria de {NOMBRE}", style="Detener.TButton", command=self.borrar_memoria).pack(side="left")
        ttk.Button(fila, text="Actualizar", command=self.mostrar_recuerdos).pack(side="left", padx=8)
        ttk.Label(caja, text="Borra conversaciones, datos aprendidos, resúmenes de sesiones, lugares, mesas y hornos recordados "
                             "y animales vistos. Conserva solo su identidad (nombre, creador, fecha y propósito).",
                  style="Tenue.TLabel", wraplength=560, justify="left").pack(anchor="w", pady=(8, 0))
        self.cargar_identidad()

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
        guardar_env({"ASISTENTE_NOMBRE": datos["nombre"][:24], "ASISTENTE_GENERO": self.v_genero.get(),
                     "ASISTENTE_VOZ": self.voz_elegida(self.v_genero.get(), self.v_voz.get())})
        cambio = antes.get("ASISTENTE_NOMBRE", "Luna") != datos["nombre"][:24] or antes.get("ASISTENTE_GENERO", "chica") != self.v_genero.get()
        datos["proposito"] = self.txt_proposito.get("1.0", "end").strip()
        try:
            guardar_identidad(datos)
        except sqlite3.Error as error:
            messagebox.showerror(NOMBRE, f"No pude guardar: {error}")
            return
        if self.componentes["cerebro"].vivo:
            self.enviar_ws("RECARGAR_IDENTIDAD")
        self.sistema("Identidad guardada." + (" El nuevo nombre y género se aplican al reiniciar el asistente y el panel." if cambio else ""))

    def mostrar_recuerdos(self):
        try:
            n = contar_recuerdos()
        except sqlite3.Error:
            n = {}
        if not n:
            self.lbl_recuerdos.configure(text="Todavía no ha guardado nada.")
            return
        self.lbl_recuerdos.configure(text=(
            f"💬 {n.get('charla', 0)} mensajes    🧠 {n.get('hechos', 0)} datos    📔 {n.get('resumenes', 0)} resúmenes de sesión\n"
            f"📍 {n.get('lugares', 0)} lugares    ⚒ {n.get('estaciones', 0)} mesas y hornos    📝 {n.get('bitacora', 0)} acciones"))

    def borrar_memoria(self):
        if not messagebox.askyesno(f"Borrar memoria de {NOMBRE}",
                                   f"{NOMBRE} olvidará todas las conversaciones, lo que ha aprendido, los resúmenes de las sesiones "
                                   "y los lugares que conoce. Solo recordará quién es y quién la creó.\n\nNo se puede deshacer. ¿Seguro?"):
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

    def enviar_ws(self, mensaje, al_fallar=None):
        def enviar():
            try:
                from websockets.sync.client import connect
                with connect(URI_BOT, open_timeout=3) as ws:
                    ws.send(mensaje)
            except Exception as error:  # el cerebro puede estar reiniciándose
                self.cola.put(("llamar", lambda: self.sistema(al_fallar or f"No pude avisar al cerebro: {error}")))
        threading.Thread(target=enviar, daemon=True).start()

    def area_texto(self, padre, fuente):
        marco = tk.Frame(padre, bg=PANEL)
        marco.pack(fill="both", expand=True, padx=10, pady=8)
        texto = tk.Text(marco, bg="#12151d", fg=TEXTO, insertbackground=TEXTO, relief="flat", wrap="word", font=fuente, padx=10, pady=8, state="disabled")
        barra = ttk.Scrollbar(marco, command=texto.yview)
        texto.configure(yscrollcommand=barra.set)
        barra.pack(side="right", fill="y")
        texto.pack(side="left", fill="both", expand=True)
        return texto

    def construir_estadisticas(self, padre):
        t = self.tarjeta(padre, "Consumo")
        t.pack(fill="x")
        ttk.Label(t, text="CPU = % del procesador entero", style="Tenue.TLabel").pack(anchor="w", pady=(0, 6))
        self.filas_stats = {}
        nombres = [("cerebro", "Cerebro"), ("voz", "Voz"), ("orbe", "Orbe"), ("tiktok", "TikTok"), ("luna", f"{NOMBRE} en total"), ("minecraft", "Minecraft"), ("sistema", "Todo el PC")]
        for clave, nombre in nombres:
            if clave == "luna":
                ttk.Separator(t).pack(fill="x", pady=5)
            fila = ttk.Frame(t, style="Panel.TFrame")
            fila.pack(fill="x", pady=(2, 0))
            fuerte = clave in ("luna", "sistema")
            ttk.Label(fila, text=nombre, style="Titulo.TLabel" if fuerte else "Panel.TLabel").pack(side="left")
            valor = ttk.Label(fila, text="—", style="Tenue.TLabel")
            valor.pack(side="right")
            barra = ttk.Progressbar(t, maximum=100, value=0, style="Horizontal.TProgressbar")
            barra.pack(fill="x", pady=(1, 1))
            self.filas_stats[clave] = (valor, barra)
        self.lbl_ia = ttk.Label(t, text="IA: —", style="Tenue.TLabel", wraplength=230)
        self.lbl_ia.pack(anchor="w", pady=(10, 0))
        self.construir_skin(padre)

    # ----------------------------------------------------------------- skin
    def construir_skin(self, padre):
        t = self.tarjeta(padre, f"Skin de {NOMBRE}")
        t.pack(fill="both", expand=True, pady=(10, 0))
        fila = ttk.Frame(t, style="Panel.TFrame")
        fila.pack(fill="x")
        self.lienzo_skin = tk.Canvas(fila, width=64, height=136, bg="#12151d", highlightthickness=0)
        self.lienzo_skin.pack(side="left", padx=(0, 10))
        info = ttk.Frame(fila, style="Panel.TFrame")
        info.pack(side="left", fill="both", expand=True)
        self.nombre_bot = leer_env().get("MC_BOT") or nick_de(NOMBRE)
        modelo, base = skin_luna.modelo_por_nombre(self.nombre_bot)
        self.skin_fina = modelo == "slim"
        ttk.Label(info, text=f"Modelo de «{self.nombre_bot}»:", style="Tenue.TLabel").pack(anchor="w")
        ttk.Label(info, text="brazos finos (Alex)" if self.skin_fina else "brazos anchos (Steve)", style="Panel.TLabel").pack(anchor="w")
        self.lbl_skin = ttk.Label(info, text="", style="Tenue.TLabel", wraplength=150, justify="left")
        self.lbl_skin.pack(anchor="w", pady=(8, 0))
        ttk.Label(t, text="PNG, URL del PNG o jugador premium", style="Tenue.TLabel").pack(anchor="w", pady=(10, 2))
        self.v_skin = tk.StringVar(value=leer_env().get("LUNA_SKIN", ""))
        ttk.Entry(t, textvariable=self.v_skin).pack(fill="x")
        botones = ttk.Frame(t, style="Panel.TFrame")
        botones.pack(fill="x", pady=(6, 0))
        ttk.Button(botones, text="📁 Elegir PNG", command=self.elegir_png).pack(side="left")
        self.btn_skin = ttk.Button(botones, text="Aplicar skin", command=self.aplicar_skin)
        self.btn_skin.pack(side="right")
        self.mostrar_skin_guardada()

    def mostrar_skin_guardada(self):
        if SKIN_GUARDADA.exists():
            try:
                self.pintar_skin(skin_luna.normalizar(skin_luna.Image.open(SKIN_GUARDADA)))
                self.lbl_skin.configure(text="Activa en el juego" if skin_luna.pack_activo() else "Pack creado; actívalo en Minecraft")
                return
            except (OSError, ValueError):
                pass
        self.lbl_skin.configure(text="Sin skin propia: usa la de por defecto")

    def pintar_skin(self, img):
        vista = skin_luna.vista_frontal(img, self.skin_fina, escala=4)
        self.foto_skin = ImageTk.PhotoImage(vista)
        self.lienzo_skin.delete("all")
        self.lienzo_skin.create_image(32, 68, image=self.foto_skin)

    def elegir_png(self):
        ruta = filedialog.askopenfilename(title=f"Skin de {NOMBRE}", filetypes=[("Skin de Minecraft", "*.png")])
        if ruta:
            self.v_skin.set(ruta)
            self.aplicar_skin()

    def aplicar_skin(self):
        origen = self.v_skin.get().strip()
        self.btn_skin.configure(state="disabled")
        self.lbl_skin.configure(text="Cargando skin…")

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
        self.btn_skin.configure(state="normal")
        self.pintar_skin(img)
        if activado:
            self.lbl_skin.configure(text="Lista: se verá al abrir Minecraft")
            self.sistema(f"Skin de {NOMBRE} aplicada y activada. Se verá la próxima vez que abras Minecraft." + aviso)
        elif skin_luna.pack_activo():
            self.lbl_skin.configure(text="Lista: pulsa F3+T en el juego")
            self.sistema(f"Skin de {NOMBRE} actualizada. En Minecraft pulsa F3+T para recargar las texturas." + aviso)
        else:
            self.lbl_skin.configure(text="Actívala en Minecraft (mira la conversación)")
            self.sistema("Skin lista. Como Minecraft está abierto, actívala una sola vez: Opciones → Paquetes de recursos → "
                         "pasa «LunaAI_Skin» a la derecha → Hecho." + aviso)

    def skin_fallida(self, error):
        self.btn_skin.configure(state="normal")
        self.lbl_skin.configure(text="No se pudo aplicar")
        self.sistema(f"No pude poner la skin: {error}")

    # ---------------------------------------------------------- configuración
    def cargar_config(self):
        env = leer_env()
        self.v_jugador.set(env.get("MC_JUGADOR", ""))
        self.v_puerto.set(env.get("MC_PUERTO", ""))
        self.v_groq.set(env.get("GROQ_API_KEY", ""))
        self.v_groq2.set(env.get("GROQ_API_KEY_2", ""))
        self.v_gemini.set(env.get("GEMINI_API_KEY", ""))
        self.v_usuario_tt.set(env.get("TIKTOK_USUARIO", ""))
        self.v_servidor.set(env.get("MC_SERVIDOR", ""))
        self.v_donde.set("servidor" if env.get("MC_SERVIDOR", "") else "lan")
        self.v_cuenta.set(CUENTAS.get(env.get("MC_CUENTA", "offline"), CUENTAS["offline"]))
        self.v_nombre_bot.set(env.get("MC_BOT", "") or nick_de(NOMBRE))
        self.v_version.set(env.get("MC_VERSION", "") if env.get("MC_VERSION", "") in VERSIONES else VERSIONES[0])
        self.v_chat.set(MODOS_CHAT.get(env.get("MC_CHAT", "publico"), MODOS_CHAT["publico"]))
        self.actualizar_puerto()
        self.actualizar_donde()
        self.actualizar_tiktok()

    def guardar_config(self, avisar=True):
        guardar_env({
            "MC_JUGADOR": self.v_jugador.get().strip(),
            "GROQ_API_KEY": self.v_groq.get().strip(),
            "GROQ_API_KEY_2": self.v_groq2.get().strip(),
            "GEMINI_API_KEY": self.v_gemini.get().strip(),
            "TIKTOK_USUARIO": self.v_usuario_tt.get().strip().lstrip("@"),
            **({"MC_PUERTO": self.v_puerto.get().strip()} if self.v_puerto.get().strip() else {}),
            **self.ajustes_juego(),
        })
        if avisar:
            self.sistema("Configuración guardada en .env")

    def actualizar_puerto(self):
        servidor = getattr(self, "v_donde", None) is not None and self.v_donde.get() == "servidor"
        self.e_puerto.configure(state="disabled" if self.v_auto.get() or servidor else "normal")

    def actualizar_tiktok(self):
        self.e_tiktok.configure(state="normal" if self.v_tiktok.get() else "disabled")

    # ----------------------------------------------------------- arranque
    def entorno(self):
        env = dict(os.environ)
        for k in list(env):
            if k.startswith("MC_") or k in ("GROQ_API_KEY", "GROQ_API_KEY_2", "GEMINI_API_KEY", "TIKTOK_USUARIO"):
                del env[k]  # manda lo que diga el panel, no variables viejas del sistema
        env.update({
            "MC_JUGADOR": self.v_jugador.get().strip(),
            "GROQ_API_KEY": self.v_groq.get().strip(),
            "GROQ_API_KEY_2": self.v_groq2.get().strip(),
            "GEMINI_API_KEY": self.v_gemini.get().strip(),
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
        self.sistema(f"Arrancando a {NOMBRE}…")
        if self.v_donde.get() == "servidor" and not self.v_servidor.get().strip():
            messagebox.showwarning(NOMBRE, "Escribe la dirección del servidor en la pestaña «Dónde jugar», o elige tu mundo LAN.")
            return
        lan_manual = self.v_donde.get() == "lan" and not self.v_auto.get() and self.v_puerto.get().strip().isdigit()
        puerto = [self.v_puerto.get().strip()] if lan_manual else []
        self.lanzar("cerebro", [node, "--disable-warning=ExperimentalWarning", "bot.js", *puerto], CARPETA_BOT, con_entrada=True)
        python = python_consola()
        # Las demás partes esperan a que el cerebro abra su puerto (lo reintentan solas, pero así arrancan más limpias).
        def resto():
            if not self.componentes["cerebro"].vivo:
                return
            if self.v_voz.get():
                self.lanzar("voz", [python, "sentidos.py"], CARPETA_VOZ)
            if self.v_orbe.get():
                self.lanzar("orbe", [python, "voice_orb.py"], CARPETA_VOZ)
                # El orbe no escribe nada: si sigue vivo a los 3 s, está en pantalla.
                self.raiz.after(3000, lambda: self.componentes["orbe"].vivo and self.cambiar_estado("orbe", "listo", "en pantalla"))
            if self.v_tiktok.get():
                self.lanzar("tiktok", [python, "tiktok_luna.py", self.v_usuario_tt.get().strip().lstrip("@")], CARPETA_VOZ)
        self.raiz.after(2500, resto)
        self.btn_iniciar.configure(state="disabled")
        self.btn_detener.configure(state="normal")
        self.lbl_general.configure(text="Arrancando…", fg=AMARILLO)

    def detener(self):
        self.sistema(f"Deteniendo a {NOMBRE} (guardando el resumen de la sesión)…")
        self.btn_detener.configure(state="disabled")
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
                    normal = codigo == 0 or self.cerrando or self.deteniendo
                    self.cambiar_estado(clave, "apagado" if normal else "error", "apagado" if normal else f"se cerró ({codigo})")
                    self.revisar_general()
                elif tipo == "stats":
                    self.mostrar_stats(dato)
                elif tipo == "llamar":
                    dato()
                elif tipo == "detenido":
                    self.deteniendo = False
                    self.btn_iniciar.configure(state="normal")
                    self.btn_detener.configure(state="disabled")
                    self.lbl_general.configure(text="Apagada", fg=TENUE)
                    self.sistema(f"{NOMBRE} {g('detenida', 'detenido')}.")
                    if self.cerrando:
                        self.raiz.destroy()
                        return
        except queue.Empty:
            pass
        self.raiz.after(100, self.procesar_cola)

    def al_recibir_linea(self, clave, linea):
        self.anadir(self.registros[clave], time.strftime("%H:%M:%S ") + linea + "\n")
        if clave == "cerebro":
            self.interpretar_cerebro(linea)
        elif clave == "voz":
            if "[Oído] Cargando" in linea:
                self.cambiar_estado("voz", "arrancando", "cargando Whisper…")
            elif "[Luna] Conectada" in linea:
                self.cambiar_estado("voz", "listo", "pulsa V para hablar")
            elif "Sin conexión" in linea:
                self.cambiar_estado("voz", "esperando", "esperando al cerebro")
        elif clave == "orbe":
            self.cambiar_estado("orbe", "listo", "en pantalla")
        elif clave == "tiktok":
            if "Conectado al directo" in linea:
                self.cambiar_estado("tiktok", "listo", "en directo")
            elif "no está en directo" in linea:
                self.cambiar_estado("tiktok", "esperando", "esperando el directo")
            elif "Conectado con bot.js" in linea and self.componentes["tiktok"].estado == "arrancando":
                self.cambiar_estado("tiktok", "esperando", "buscando el directo")

    def interpretar_cerebro(self, linea):
        m = re.match(r"^\[(\w+)\]\s*(.*)$", linea)
        if not m:
            return
        etiqueta, resto = m.groups()
        if etiqueta == "Jugador":
            self.charla("Tú", resto, "tu")
        elif etiqueta == "Luna":
            self.charla(NOMBRE, resto, "luna")
        elif etiqueta == "TikTok":
            self.charla("TikTok", resto, "tiktok")
        elif etiqueta in ("Plan", "Agente") and self.mostrar_acciones.get():
            self.charla("acción", resto, "accion")
        elif etiqueta == "Cuenta":
            self.pedir_inicio_sesion(resto)
        elif etiqueta == "IA":
            self.lbl_ia.configure(text=f"IA: {resto[:80]}")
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
                barra.configure(value=0)
                continue
            cpu, ram = medida
            gb = ram / 1024 ** 3
            texto_ram = f"{gb:.1f} GB" if gb >= 1 else f"{ram / 1024 ** 2:.0f} MB"
            valor.configure(text=f"CPU {cpu:4.1f}%  ·  {texto_ram} ({100 * ram / ram_total:.1f}%)")
            barra.configure(value=min(100, cpu))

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
        self.anadir(w, time.strftime("%H:%M  "), "hora")
        if etiqueta == "accion":
            self.anadir(w, f"⚙ {texto}\n", "accion")
        else:
            self.anadir(w, f"{quien}: ", etiqueta, "nombre")
            self.anadir(w, f"{texto}\n", etiqueta)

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
        self.anadir(self.txt_charla, time.strftime("%H:%M  ") + f"— {texto}\n", "sistema")

    def cambiar_estado(self, clave, estado, detalle):
        comp = self.componentes[clave]
        comp.estado, comp.detalle = estado, detalle
        punto, etiqueta = self.puntos[clave]
        punto.itemconfigure("p", fill=ESTADOS[estado])
        etiqueta.configure(text=detalle)

    def revisar_general(self):
        if not any(c.vivo for c in self.componentes.values()):
            return
        cerebro = self.componentes["cerebro"]
        if cerebro.estado == "listo":
            self.lbl_general.configure(text=f"● {NOMBRE} está jugando", fg=VERDE)
        elif cerebro.vivo:
            self.lbl_general.configure(text=f"● {cerebro.detalle}", fg=AMARILLO)
        else:
            self.lbl_general.configure(text="● El cerebro se cerró", fg=ROJO)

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
