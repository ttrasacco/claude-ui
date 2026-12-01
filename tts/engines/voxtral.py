"""Voxtral 4B TTS (Mistral) via mlx-audio. Voix française : fr_female (ou fr_male).

Licence des poids : CC-BY-NC (usage non commercial).
"""
from __future__ import annotations

import os
from typing import Iterator

import numpy as np

MODEL = os.environ.get("CLAUDE_UI_TTS_MODEL", "mlx-community/Voxtral-4B-TTS-2603-mlx-6bit")
VOICE = os.environ.get("CLAUDE_UI_TTS_VOICE", "fr_female")
# Durée approximative de chaque morceau en streaming : plus court = premier son plus tôt.
STREAM_INTERVAL = float(os.environ.get("CLAUDE_UI_TTS_STREAM_INTERVAL", "0.8"))


def _mono(audio) -> np.ndarray:
    return np.asarray(audio, dtype=np.float32).reshape(-1)


class Engine:
    #: taille max d'un morceau envoyé au modèle : un paragraphe entier tient largement (limite du modèle : environ 5 min d'audio)
    max_chars = 1200

    def __init__(self) -> None:
        from mlx_audio.tts.utils import load_model

        self._model = load_model(MODEL)
        self.sample_rate = int(self._model.sample_rate)

    def synthesize(self, text: str) -> np.ndarray:
        chunks = [_mono(r.audio) for r in self._model.generate(text=text, voice=VOICE)]
        return np.concatenate(chunks) if chunks else np.zeros(0, dtype=np.float32)

    def stream(self, text: str) -> Iterator[np.ndarray]:
        for r in self._model.generate(text=text, voice=VOICE, stream=True, streaming_interval=STREAM_INTERVAL):
            yield _mono(r.audio)
