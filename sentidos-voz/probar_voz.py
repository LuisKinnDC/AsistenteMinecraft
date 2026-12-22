"""Dice una frase de ejemplo con una voz de edge-tts (lo usa el botón «Probar voz» del panel).

Uso: python probar_voz.py <voz> <tono> <frase>
"""
import asyncio
import os
import sys
import tempfile
import time

os.environ.setdefault("PYGAME_HIDE_SUPPORT_PROMPT", "1")
import edge_tts
import pygame


async def main(voz, tono, frase):
    descriptor, ruta = tempfile.mkstemp(prefix="voz_", suffix=".mp3")
    os.close(descriptor)
    try:
        await edge_tts.Communicate(frase, voz, pitch=tono, rate="+5%").save(ruta)
        pygame.mixer.init()
        pygame.mixer.music.load(ruta)
        pygame.mixer.music.play()
        while pygame.mixer.music.get_busy():
            time.sleep(0.1)
        pygame.mixer.music.unload()
    finally:
        os.remove(ruta)


if __name__ == "__main__":
    asyncio.run(main(sys.argv[1], sys.argv[2], " ".join(sys.argv[3:]) or "Hola, ¿qué hacemos hoy?"))
