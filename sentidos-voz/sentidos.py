"""Luna AI - Oído (faster-whisper, Push-to-Talk) y voz (edge-tts, reproducida con sounddevice).

Mantén presionada la tecla V (o el botón BOOT del ESP-32S) para hablar.
Si el asistente está hablando, presionar V lo interrumpe.
"""

import asyncio
import os
import re
import sys
import threading
import time
from collections import deque

import ctypes

import numpy as np
import psutil
import sounddevice as sd
import websockets
from faster_whisper import WhisperModel

# El Python incluido en el instalador (embebido) no busca módulos en la carpeta del script: se añade a mano.
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import voz_audio

# ---------------------------------------------------------------- Configuración
URI_BOT = os.environ.get("LUNA_WS", "ws://localhost:8080")
TECLA_HABLAR = "v"
# Con ruido o silencio, Whisper a veces "oye" frases de subtítulos de YouTube: no se envían (gastarían IA para nada).
FANTASMAS_WHISPER = re.compile(r"subt[ií]tul|amara\.org|gracias por (ver|mirar|su atenci)|suscr[ií]b|dale like|deja tu like|www\.|"
                               r"\.com\b|pr[oó]ximo (video|v[ií]deo)", re.I)
# Se pregunta a Windows si la tecla está pulsada ahora mismo (GetAsyncKeyState): funciona tenga el foco
# la ventana que tenga, y no depende de un "gancho" de teclado, que Windows quita en silencio si el
# programa tarda en responder (por ejemplo, mientras carga Whisper).
CODIGO_TECLA = ord(TECLA_HABLAR.upper())
_estado_tecla = ctypes.windll.user32.GetAsyncKeyState
# Nombre, género y voz del asistente: se eligen en el panel.
NOMBRE = os.environ.get("ASISTENTE_NOMBRE", "").strip() or "Luna"
ES_CHICO = os.environ.get("ASISTENTE_GENERO", "").lower() == "chico"
VOZ = os.environ.get("ASISTENTE_VOZ", "").strip() or ("es-MX-JorgeNeural" if ES_CHICO else "es-MX-DaliaNeural")
# La voz de Luna (Dalia) va un poco más aguda; las demás, con su tono natural salvo que se pida otro.
TONO = os.environ.get("ASISTENTE_TONO", "").strip() or ("+18Hz" if VOZ == "es-MX-DaliaNeural" else "+0Hz")
VELOCIDAD = "+5%"
# La voz acompaña lo que siente (bot.js manda ANIMO:<emoción> antes de cada frase): (tono en Hz, velocidad en %) que se suman.
VOZ_SEGUN_ANIMO = {
    "alegria": (5, 6), "orgullo": (3, 2), "carino": (2, -5), "curiosidad": (4, 0), "miedo": (9, 13),
    "enojo": (-5, 4), "tristeza": (-8, -13), "cansancio": (-6, -11),
}


def sumar(base, extra, unidad):
    """("+18Hz", 5, "Hz") -> "+23Hz"."""
    numero = re.match(r"[+-]?\d+", base)
    return f"{int(numero.group()) + extra if numero else extra:+d}{unidad}"



def elegir_whisper():
    """small en PCs con 12 GB o más y 6+ núcleos; base en los demás (unas 3 veces más rápido y ~250 MB menos de RAM).
    Se puede forzar con LUNA_WHISPER=tiny|base|small en .env."""
    pedido = os.environ.get("LUNA_WHISPER", "").strip().lower()
    if pedido in ("tiny", "base", "small", "medium"):
        return pedido
    return "small" if psutil.virtual_memory().total >= 12 * 2**30 and NUCLEOS >= 6 else "base"


NUCLEOS = psutil.cpu_count(logical=False) or 2
HILOS_WHISPER = max(1, min(4, NUCLEOS - 1))  # deja al menos un núcleo libre para Minecraft
MODELO_WHISPER = elegir_whisper()
DISPOSITIVO_WHISPER = "cpu"  # "cuda" si tienes las librerías CUDA de NVIDIA
PRECISION_WHISPER = "int8"  # "float16" con cuda

FRECUENCIA = 16_000
TAM_BLOQUE = 800  # 50 ms
DURACION_MIN_S = 0.35  # ignora toques accidentales
DURACION_MAX_S = 30.0
MAX_FRASES_EN_COLA = 4

VOCABULARIO = (
    f"{NOMBRE}, Minecraft, pica troncos, roble, piedra, carbón, hierro, craftea, espada, pico, "
    f"mesa, cofre, guarda, casa, mina, sígueme, quédate {'quieto' if ES_CHICO else 'quieta'}, dame tus cosas. "
    "Recoge una flor y conviértela en tinte. Ven, sígueme, no te quedes. Vamos a buscar una aldea. Quita la mesa de crafteo. Pásamela. "
    "¿Y qué más? ¿Qué hacemos? ¿Cómo estás? Creeper, zombi, antorchas, vamos a explorar."
)


class Microfono:
    """Graba solo mientras se pide, con 200 ms previos para no cortar la primera sílaba."""

    def __init__(self):
        self._candado = threading.Lock()
        self._previo = deque(maxlen=4)
        self._bloques = []
        self._grabando = False
        self._stream = sd.InputStream(
            samplerate=FRECUENCIA, channels=1, dtype="float32", blocksize=TAM_BLOQUE, callback=self._recibir
        )

    def abrir(self):
        self._stream.start()

    def _recibir(self, datos, _cuadros, _tiempo, _estado):
        bloque = datos[:, 0].copy()
        with self._candado:
            if self._grabando:
                self._bloques.append(bloque)
            else:
                self._previo.append(bloque)

    def empezar(self):
        with self._candado:
            self._bloques = list(self._previo)
            self._previo.clear()
            self._grabando = True

    def terminar(self):
        with self._candado:
            self._grabando = False
            bloques, self._bloques = self._bloques, []
        return np.concatenate(bloques) if bloques else np.zeros(0, dtype=np.float32)


def limpiar_para_voz(texto):
    """Quita emojis y símbolos que el sintetizador leería en voz alta."""
    texto = re.sub(r"[^\w\s.,;:!?¡¿'\"()%+\-]", " ", texto)
    return re.sub(r"\s+", " ", texto.replace("_", " ")).strip()


class Sentidos:
    def __init__(self):
        self.ws = None
        self.boton_esp32 = False
        self.interrumpir = asyncio.Event()
        self.animo = "calma"
        self.frases = deque()
        self.hay_frases = asyncio.Event()
        self.grabando = False
        self.microfono = Microfono()
        print(f"[Oído] Cargando faster-whisper '{MODELO_WHISPER}' ({HILOS_WHISPER} hilos)...")
        self.whisper = WhisperModel(MODELO_WHISPER, device=DISPOSITIVO_WHISPER, compute_type=PRECISION_WHISPER,
                                    cpu_threads=HILOS_WHISPER)

    async def enviar(self, mensaje):
        """Envía si hay conexión; una caída no debe interrumpir la voz ni el micrófono."""
        if self.ws is None:
            return
        try:
            await self.ws.send(mensaje)
        except websockets.ConnectionClosed:
            pass

    # ------------------------------------------------------------------ Conexión
    async def bucle_conexion(self):
        while True:
            try:
                async with websockets.connect(URI_BOT) as ws:
                    self.ws = ws
                    print(f"[Luna] Conectada. Mantén '{TECLA_HABLAR.upper()}' (o BOOT en el ESP-32S) para hablar.")
                    async for mensaje in ws:
                        self.recibir(mensaje)
            except (OSError, websockets.WebSocketException):
                pass
            finally:
                self.ws = None
                self.boton_esp32 = False
            print("[Luna] Sin conexión con bot.js, reintentando en 3 s...")
            await asyncio.sleep(3)

    def recibir(self, mensaje):
        if mensaje.startswith("DECIR:"):
            texto = limpiar_para_voz(mensaje[len("DECIR:"):])
            if not texto:
                return
            while len(self.frases) >= MAX_FRASES_EN_COLA:
                self.frases.popleft()  # mejor perder lo viejo que hablar con retraso
            self.frases.append((texto, self.animo))
            self.hay_frases.set()
        elif mensaje.startswith("ANIMO:"):
            self.animo = mensaje[len("ANIMO:"):]
        elif mensaje in ("PTT:1", "PTT:0"):
            self.boton_esp32 = mensaje.endswith("1")

    # ----------------------------------------------------------------------- Voz
    async def bucle_voz(self):
        while True:
            await self.hay_frases.wait()
            if not self.frases:
                self.hay_frases.clear()
                continue
            while self.grabando:
                await asyncio.sleep(0.05)
            if not self.frases:
                continue
            texto, animo = self.frases.popleft()
            try:
                await self.hablar(texto, animo)
            except Exception as error:  # edge-tts depende de internet: se salta la frase y se sigue
                print(f"[Voz] No pude decir la frase: {error}")

    async def hablar(self, texto, animo="calma"):
        self.interrumpir.clear()
        tono, velocidad = VOZ_SEGUN_ANIMO.get(animo, (0, 0))
        mp3 = await asyncio.wait_for(
            voz_audio.sintetizar(texto, VOZ, sumar(TONO, tono, "Hz"), sumar(VELOCIDAD, velocidad, "%")), timeout=15)
        if self.interrumpir.is_set() or not mp3:
            return
        print(f"[Luna] {texto}")
        voz_audio.reproducir(*voz_audio.decodificar(mp3))
        await self.enviar("HABLANDO:1")  # justo al sonar, para que el orbe vaya sincronizado
        try:
            while voz_audio.sonando() and not self.interrumpir.is_set():
                await asyncio.sleep(0.03)
        finally:
            voz_audio.detener()
            await self.enviar("HABLANDO:0")

    # ---------------------------------------------------------------------- Oído
    def presionado(self):
        return self.boton_esp32 or bool(_estado_tecla(CODIGO_TECLA) & 0x8000)

    async def bucle_oido(self):
        self.microfono.abrir()
        while True:
            if not self.presionado():
                await asyncio.sleep(0.02)
                continue

            self.grabando = True
            self.interrumpir.set()
            self.frases.clear()
            self.microfono.empezar()
            inicio = time.monotonic()
            await self.enviar("ESCUCHANDO:1")
            try:
                while self.presionado() and time.monotonic() - inicio < DURACION_MAX_S:
                    await asyncio.sleep(0.02)
            finally:
                duracion = time.monotonic() - inicio
                audio = self.microfono.terminar()
                self.grabando = False
                await self.enviar("ESCUCHANDO:0")

            if duracion >= DURACION_MIN_S:
                soltado = time.monotonic()
                texto = await asyncio.to_thread(self.transcribir, audio)
                if len(texto) > 1 and FANTASMAS_WHISPER.search(texto):
                    print(f"[Oído] Ignorado (ruido que Whisper confundió con texto): {texto}")
                elif len(texto) > 1:
                    print(f"[Tú] {texto}")
                    print(f"[Tiempo] Tardé {time.monotonic() - soltado:.1f} s en entender {duracion:.1f} s de voz.")
                    await self.enviar(f"VOZ:{texto}")
            while duracion >= DURACION_MAX_S and self.presionado():
                await asyncio.sleep(0.05)  # tecla atascada: espera a que se suelte

    def transcribir(self, audio):
        segmentos, _ = self.whisper.transcribe(
            audio,
            language="es",
            beam_size=1,
            # Sin esto, con frases repetidas ("ven, ven, ven") Whisper vuelve a empezar hasta 5 veces: tardaba 16 s.
            temperature=0.0,
            vad_filter=True,
            condition_on_previous_text=False,
            initial_prompt=VOCABULARIO,
        )
        # Lo que Whisper "oye" sin estar seguro (ruido, teclas, un suspiro) no se envía: Luna respondería a algo que nadie dijo.
        return " ".join(s.text.strip() for s in segmentos if not (s.no_speech_prob > 0.6 and s.avg_logprob < -0.9)).strip()

    async def ejecutar(self):
        await asyncio.gather(self.bucle_conexion(), self.bucle_voz(), self.bucle_oido())


async def main():
    await Sentidos().ejecutar()


if __name__ == "__main__":
    sys.stdout.reconfigure(errors="replace")  # los emojis no deben romper la consola
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        print("\n[Luna] Sentidos apagados.")
