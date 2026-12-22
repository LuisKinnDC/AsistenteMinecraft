"""Luna AI - Puente de TikTok Live: comentarios "!ia ..." (también !IA o !Ia) y regalos hacia bot.js.

Uso:  python tiktok_luna.py [@usuario]
Sin argumento usa TIKTOK_USUARIO del archivo .env de la raíz del proyecto.
"""

import asyncio
import json
import os
import re
import sys
import time
from collections import deque
from pathlib import Path

import websockets
from dotenv import load_dotenv
from TikTokLive import TikTokLiveClient
from TikTokLive.client.errors import UserNotFoundError, UserOfflineError
from TikTokLive.events import CommentEvent, ConnectEvent, FollowEvent, GiftEvent, RoomUserSeqEvent

load_dotenv(Path(__file__).resolve().parent.parent / ".env")

URI_BOT = os.environ.get("LUNA_WS", "ws://localhost:8080")
PREFIJO = re.compile(r"^\s*!ia\b[\s,:]*", re.IGNORECASE)  # !ia, !IA, !Ia
MAX_COLA = 5
# Segundos entre respuestas a "!ia" (se elige en el panel, pestaña TikTok). Más tiempo = la cuota de Gemini dura más.
try:
    COOLDOWN_S = max(3, int(os.environ.get("TIKTOK_COOLDOWN_S", "10") or 10))
except ValueError:
    COOLDOWN_S = 10
MAX_TEXTO = 200
REINTENTO_OFFLINE_S = 30
REINTENTO_ERROR_S = 60  # TikTokLive limita las conexiones por hora: no conviene insistir


class Cola:
    """Máximo 5 peticiones. Los regalos tienen prioridad sobre los comentarios."""

    def __init__(self):
        self._pendientes = deque()
        self._hay = asyncio.Event()

    def agregar(self, tipo, datos):
        if len(self._pendientes) >= MAX_COLA:
            comentario = next((p for p in self._pendientes if p[0] == "TIKTOK"), None)
            if tipo != "REGALO" or comentario is None:
                return False
            self._pendientes.remove(comentario)
        self._pendientes.append((tipo, datos))
        self._hay.set()
        return True

    async def esperar(self):
        while not self._pendientes:
            self._hay.clear()
            await self._hay.wait()

    def sacar(self):
        elegido = next((p for p in self._pendientes if p[0] == "REGALO"), self._pendientes[0])
        self._pendientes.remove(elegido)
        return elegido


def nombre_de(usuario):
    if usuario is None:
        return "alguien"
    return getattr(usuario, "nickname", "") or getattr(usuario, "nick_name", "") or usuario.unique_id or "alguien"


async def bucle_envio(cola):
    """Entrega una petición cada COOLDOWN_S segundos y sobrevive a reinicios de bot.js."""
    ultimo = float("-inf")
    while True:
        try:
            async with websockets.connect(URI_BOT) as ws:
                print("[Luna] Conectado con bot.js")
                # Hay que leer lo que llega para que no se llene el búfer de la conexión.
                lector = asyncio.create_task(ws.wait_closed())
                vaciado = asyncio.create_task(vaciar(ws))
                try:
                    while True:
                        espera = asyncio.create_task(cola.esperar())
                        await asyncio.wait({espera, lector}, return_when=asyncio.FIRST_COMPLETED)
                        if lector.done():
                            espera.cancel()
                            break
                        pausa = COOLDOWN_S - (time.monotonic() - ultimo)
                        if pausa > 0:
                            await asyncio.sleep(pausa)
                        if lector.done():
                            break
                        tipo, datos = cola.sacar()
                        await ws.send(f"{tipo}:{json.dumps(datos, ensure_ascii=False)}")
                        ultimo = time.monotonic()
                finally:
                    lector.cancel()
                    vaciado.cancel()
        except (OSError, websockets.WebSocketException):
            pass
        print("[Luna] Sin conexión con bot.js, reintentando en 3 s...")
        await asyncio.sleep(3)


async def vaciar(ws):
    try:
        async for _ in ws:
            pass
    except websockets.ConnectionClosed:
        pass


def crear_cliente(usuario, cola):
    cliente = TikTokLiveClient(unique_id=usuario)

    async def al_conectar(_evento: ConnectEvent):
        print(f"[TikTok] Conectado al directo de @{cliente.unique_id}")

    async def al_comentar(evento: CommentEvent):
        comentario = evento.comment or ""
        coincidencia = PREFIJO.match(comentario)
        if not coincidencia:
            return
        texto = comentario[coincidencia.end():].strip()[:MAX_TEXTO]
        if not texto:
            return
        nombre = nombre_de(evento.user)
        aceptado = cola.agregar("TIKTOK", {"usuario": nombre, "texto": texto})
        print(f"[TikTok] {nombre}: {texto}{'' if aceptado else '  (cola llena, descartado)'}")

    async def al_regalar(evento: GiftEvent):
        if evento.streaking:
            return  # racha en curso: se agradece una sola vez, al terminar
        regalo = (evento.gift.name if evento.gift else "") or "un regalo"
        cantidad = max(evento.repeat_count or 1, 1)
        nombre = nombre_de(evento.user)
        cola.agregar("REGALO", {"usuario": nombre, "regalo": regalo, "cantidad": cantidad})
        print(f"[TikTok] {nombre} envió {cantidad}x {regalo}")

    # Solo para el panel (pestaña TikTok): espectadores y seguidores nuevos. No se envían a Luna.
    ultimo = {"espectadores": None, "hora": 0.0}

    async def al_contar(evento: RoomUserSeqEvent):
        total = evento.total or 0
        if total != ultimo["espectadores"] and time.monotonic() - ultimo["hora"] > 15:
            ultimo.update(espectadores=total, hora=time.monotonic())
            print(f"[TikTok] Espectadores: {total}")

    async def al_seguir(evento: FollowEvent):
        print(f"[TikTok] {nombre_de(evento.user)} te empezó a seguir")

    cliente.add_listener(ConnectEvent, al_conectar)
    cliente.add_listener(RoomUserSeqEvent, al_contar)
    cliente.add_listener(FollowEvent, al_seguir)
    cliente.add_listener(CommentEvent, al_comentar)
    cliente.add_listener(GiftEvent, al_regalar)
    return cliente


async def bucle_tiktok(usuario, cola):
    while True:
        espera = REINTENTO_ERROR_S
        try:
            cliente = crear_cliente(usuario, cola)
            # process_connect_events=False: no responder comentarios anteriores a la conexión.
            tarea = await cliente.start(process_connect_events=False)
            await tarea
            print("[TikTok] Conexión con el directo terminada.")
            espera = REINTENTO_OFFLINE_S
        except UserOfflineError:
            print(f"[TikTok] @{usuario} no está en directo todavía.")
            espera = REINTENTO_OFFLINE_S
        except UserNotFoundError:
            print(f"[TikTok] No encuentro a @{usuario}, o su cuenta no tiene acceso a LIVE.")
        except Exception as error:  # la librería lanza errores muy variados (firma, red, bloqueo)
            print(f"[TikTok] {type(error).__name__}: {error}")
        print(f"[TikTok] Reintento en {espera} s...")
        await asyncio.sleep(espera)


async def main():
    usuario = (sys.argv[1] if len(sys.argv) > 1 else os.environ.get("TIKTOK_USUARIO", "")).strip().lstrip("@")
    if not usuario:
        sys.exit("Indica tu usuario: python tiktok_luna.py @usuario  (o TIKTOK_USUARIO en .env)")
    cola = Cola()
    await asyncio.gather(bucle_envio(cola), bucle_tiktok(usuario, cola))


if __name__ == "__main__":
    sys.stdout.reconfigure(errors="replace")  # los emojis no deben romper la consola
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        print("\n[TikTok] Puente cerrado.")
