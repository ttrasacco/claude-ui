"""Kokoro-82M via mlx-audio (Apple Silicon). Voix française : ff_siwis."""
from __future__ import annotations

import os

import numpy as np

MODEL = os.environ.get("CLAUDE_UI_TTS_MODEL", "mlx-community/Kokoro-82M-bf16")
VOICE = os.environ.get("CLAUDE_UI_TTS_VOICE", "ff_siwis")
SPEED = float(os.environ.get("CLAUDE_UI_TTS_SPEED", "1.0"))


class Engine:
    #: taille max d'un morceau envoyé au modèle (Kokoro tronque au-delà d'environ 510 phonèmes : morceaux courts)
    max_chars = 220

    def __init__(self) -> None:
        from mlx_audio.tts.utils import load_model

        self._model = load_model(MODEL)
        self.sample_rate = int(self._model.sample_rate)

    def synthesize(self, text: str) -> np.ndarray:
        chunks = [
            np.asarray(r.audio, dtype=np.float32).reshape(-1)
            for r in self._model.generate(text=text, voice=VOICE, speed=SPEED, lang_code="f", verbose=False)
        ]
        return np.concatenate(chunks) if chunks else np.zeros(0, dtype=np.float32)
