"""Changement de vitesse de la voix sans changer sa hauteur (étirement temporel WSOLA), en continu.

Principe : on découpe le son en trames de ~43 ms qui se recouvrent de moitié, et on les recolle en
avançant dans l'entrée plus vite (ou moins vite) que dans la sortie. Pour éviter les à-coups, chaque
trame est choisie, à ± 10 ms près de sa position théorique, là où elle prolonge le mieux la précédente
(corrélation maximale). La voix garde sa hauteur : pas d'effet « voix de souris » en accéléré.

Fonctionne morceau par morceau (le moteur produit l'audio en continu) : `process` rend ce qui est
définitif, `flush` le reste à la fin d'un passage. La vitesse peut changer à tout moment (self.speed est
relue à chaque trame) : elle s'applique dès le bloc audio suivant.
"""
from __future__ import annotations

import numpy as np
from numpy.lib.stride_tricks import sliding_window_view


class TimeStretcher:
    def __init__(self, speed: float, sample_rate: int = 24000) -> None:
        self.speed = float(speed)
        n = 1 << int(round(np.log2(sample_rate * 0.043)))  # ~43 ms, puissance de 2 (1024 à 24 kHz)
        self.n = n
        self.hs = n // 2  # pas en sortie (recouvrement de moitié)
        self.tol = n // 4  # recherche du meilleur raccord à ± ~10 ms
        # Hann périodique : avec un recouvrement de moitié, les fenêtres se somment exactement à 1.
        self.win = (0.5 - 0.5 * np.cos(2 * np.pi * np.arange(n) / n)).astype(np.float32)
        self.inp = np.zeros(0, dtype=np.float32)
        self.in0 = 0  # position absolue de inp[0]
        self.pos = 0.0  # position théorique de la prochaine trame dans l'entrée
        self.prev: int | None = None  # position réelle de la trame précédente
        self.acc = np.zeros(n, dtype=np.float32)  # sortie en cours d'addition
        self.out0 = 0  # position absolue de acc[0]
        self.k = 0  # nombre de trames posées

    def _segment(self, start: int, length: int) -> np.ndarray:
        """Entrée de [start, start+length[ en positions absolues, complétée de zéros au-delà."""
        a = start - self.in0
        seg = self.inp[max(a, 0) : a + length]
        if a < 0:
            seg = np.concatenate([np.zeros(-a, dtype=np.float32), seg])
        if len(seg) < length:
            seg = np.concatenate([seg, np.zeros(length - len(seg), dtype=np.float32)])
        return seg

    def _run(self, final: bool) -> np.ndarray:
        n, hs, tol = self.n, self.hs, self.tol
        end = self.in0 + len(self.inp)
        while True:
            p = int(round(self.pos))
            if final:
                if p >= end:
                    break
            elif p + tol + n > end:
                break  # pas encore assez d'entrée pour chercher le raccord
            if self.prev is None:
                best = p
            else:
                lo = max(p - tol, self.in0)
                target = self._segment(self.prev + hs, n)  # ce qui prolongerait naturellement la trame précédente
                region = self._segment(lo, (p + tol) - lo + n)
                cands = sliding_window_view(region, n)
                energy = np.sqrt(np.einsum("ij,ij->i", cands, cands)) + 1e-9
                best = lo + int(np.argmax((cands @ target) / energy))
            frame = self._segment(best, n) * self.win
            o = self.k * hs - self.out0
            if o + n > len(self.acc):
                self.acc = np.concatenate([self.acc, np.zeros(o + n - len(self.acc), dtype=np.float32)])
            self.acc[o : o + n] += frame
            self.prev = best
            self.k += 1
            self.pos += hs * self.speed
        # Ce qui précède la prochaine trame ne recevra plus rien : c'est définitif.
        done = self.k * hs - self.out0 if not final else len(self.acc)
        out, self.acc = self.acc[:done].copy(), self.acc[done:]
        self.out0 += done
        # On garde l'entrée encore utile : la prochaine recherche et la prolongation de la trame précédente.
        keep_from = min(int(self.pos) - tol, (self.prev or 0) + hs)
        drop = max(0, keep_from - self.in0)
        if drop:
            self.inp = self.inp[drop:]
            self.in0 += drop
        return out

    # Toujours traité, même à 1× : la vitesse peut changer à tout moment (self.speed est relu à chaque trame),
    # il faut donc que l'état (positions, trame précédente) suive tout le flux.
    def process(self, audio: np.ndarray) -> np.ndarray:
        self.inp = np.concatenate([self.inp, np.asarray(audio, dtype=np.float32).reshape(-1)])
        return self._run(final=False)

    def flush(self) -> np.ndarray:
        out = self._run(final=True)
        # Fin : coupe la queue de silence ajoutée par les dernières trames complétées de zéros (au-delà de
        # la dernière trame, il ne reste que ce que l'entrée justifie à la vitesse du moment).
        end = self.in0 + len(self.inp)
        rest_in = max(0, end - (self.prev or 0))
        expected = (self.k - 1) * self.hs + int(round(rest_in / self.speed)) if self.k else 0
        if self.out0 > expected:
            out = out[: max(0, len(out) - (self.out0 - expected))]
        return out
