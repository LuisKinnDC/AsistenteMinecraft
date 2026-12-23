"""Dice una frase de ejemplo con una voz de edge-tts (lo usa el botón «Probar voz» del panel).

Uso: python probar_voz.py <voz> <tono> <frase>
"""
import asyncio
import os
import sys
import time

# El Python incluido en el instalador (embebido) no busca módulos en la carpeta del script: se añade a mano.
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import voz_audio


async def main(voz, tono, frase):
    voz_audio.reproducir(*voz_audio.decodificar(await voz_audio.sintetizar(frase, voz, tono, "+5%")))
    while voz_audio.sonando():
        time.sleep(0.1)


if __name__ == "__main__":
    asyncio.run(main(sys.argv[1], sys.argv[2], " ".join(sys.argv[3:]) or "Hola, ¿qué hacemos hoy?"))
