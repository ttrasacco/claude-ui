"""Interface commune des moteurs TTS.

Un moteur est chargé une fois, puis appelé phrase par phrase.
Pour ajouter un modèle : créer engines/<nom>.py avec une classe `Engine` qui
respecte ce contrat, puis lancer le serveur avec CLAUDE_UI_TTS=<nom>.
"""
from __future__ import annotations

from typing import Iterator, Protocol

import numpy as np


class TTSEngine(Protocol):
    #: fréquence d'échantillonnage de l'audio renvoyé
    sample_rate: int
    #: taille max (caractères) d'un morceau de texte envoyé au moteur. Le worker envoie
    #: des paragraphes entiers quand ils tiennent, sinon des phrases entières regroupées.
    max_chars: int

    def synthesize(self, text: str) -> np.ndarray:
        """Renvoie l'audio mono float32 (valeurs dans [-1, 1]) pour un morceau de texte (≤ max_chars)."""
        ...

    # Optionnel : si le moteur sait produire l'audio au fil de la génération, le worker
    # utilise `stream` pour que le son démarre avant la fin de la synthèse de la phrase.
    # def stream(self, text: str) -> Iterator[np.ndarray]: ...
