"""Síntesis y reproducción de la voz sin pygame: edge-tts en memoria, PyAV decodifica el MP3 y sounddevice lo reproduce."""
import io

import av
import edge_tts
import numpy as np
import sounddevice as sd


async def sintetizar(texto, voz, tono="+0Hz", velocidad="+0%"):
    """Devuelve el MP3 de la frase (bytes), sin pasar por un archivo temporal."""
    datos = bytearray()
    async for trozo in edge_tts.Communicate(texto, voz, pitch=tono, rate=velocidad).stream():
        if trozo["type"] == "audio":
            datos += trozo["data"]
    return bytes(datos)


def decodificar(mp3):
    """MP3 -> (muestras mono float32, frecuencia)."""
    trozos, frecuencia = [], 24000
    with av.open(io.BytesIO(mp3)) as contenedor:
        remuestreo = av.AudioResampler(format="flt", layout="mono")
        for cuadro in contenedor.decode(audio=0):
            frecuencia = cuadro.sample_rate
            trozos += [c.to_ndarray().reshape(-1) for c in remuestreo.resample(cuadro)]
        trozos += [c.to_ndarray().reshape(-1) for c in remuestreo.resample(None)]
    return (np.concatenate(trozos) if trozos else np.zeros(0, np.float32)), frecuencia


def reproducir(muestras, frecuencia):
    """Empieza a sonar sin bloquear; sonando() dice si sigue y detener() la corta."""
    sd.play(muestras, frecuencia)


def sonando():
    flujo = sd.get_stream()
    return flujo is not None and flujo.active


def detener():
    sd.stop()
