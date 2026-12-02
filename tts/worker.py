"""Worker TTS de claude-ui.

Lancé par le serveur Node (lib/voice/worker.js), il charge le moteur une seule fois
puis dialogue en JSON, une ligne par message :

  stdin  ← {"cmd": "play", "id": "<id>", "text": "..."}   coupe la lecture en cours et lit le texte
           {"cmd": "stop"}
           {"cmd": "speed", "value": 1.25}   vitesse de lecture (0.75 à 2), sans changer la hauteur de la voix
           {"cmd": "render", "id": "<id>", "text": "...", "path": "/…/x.wav"}   synthèse vers un fichier, sans lecture
  stdout → {"type": "ready", "engine": "...", "sampleRate": 24000}
           {"type": "started", "id": ...}
           {"type": "sentence", "id": ..., "index": 0, "total": 5}
           {"type": "done", "id": ...} | {"type": "stopped", "id": ...}
           {"type": "error", "id": ..., "message": "..."}
           {"type": "rendered", "id": ..., "path": "..."} | {"type": "render_error", "id": ..., "message": "..."}

La lecture se fait ici (sounddevice), donc le son sort même si aucun onglet n'est ouvert.
Synthèse et lecture se recouvrent : la phrase n+1 est synthétisée pendant que la phrase n joue.
"""
from __future__ import annotations

import importlib
import json
import os
import queue
import re
import sys
import threading
import time
import traceback
from contextlib import contextmanager

# Le canal JSON garde le vrai stdout ; tout le reste (logs des librairies, print, C) part sur stderr.
_proto = os.fdopen(os.dup(1), "w", buffering=1, encoding="utf-8")
os.dup2(2, 1)
sys.stdout = sys.stderr

import numpy as np  # noqa: E402
import sounddevice as sd  # noqa: E402

from stretch import TimeStretcher  # noqa: E402

_emit_lock = threading.Lock()


def emit(**msg) -> None:
    with _emit_lock:
        _proto.write(json.dumps(msg, ensure_ascii=False) + "\n")
        _proto.flush()


def log(*args) -> None:
    print("[tts]", *args, file=sys.stderr, flush=True)


# ---------- Découpage du texte ----------
#
# Le moteur reçoit des morceaux aussi longs que possible : avec tout le paragraphe sous
# les yeux, il place lui-même intonation et pauses. Couper en phrases isolées donnait
# une intonation de fin de phrase partout et des arrêts mal placés.

PARAGRAPH_PAUSE = 0.45  # silence entre deux paragraphes (s)
UNIT_PAUSE = 0.12  # silence entre deux morceaux d'un même paragraphe trop long
DEFAULT_MAX_CHARS = 1200


def _sentences(text: str) -> list[str]:
    return [s for s in re.split(r"(?<=[.!?…])\s+", text) if s]


def _cut_long_sentence(sentence: str, max_chars: int) -> list[str]:
    """Dernier recours pour une phrase plus longue que max_chars : coupe à la ponctuation."""
    out: list[str] = []
    while len(sentence) > max_chars:
        cut = max(sentence.rfind(sep, 0, max_chars) for sep in (", ", "; ", ": ", " – ", " - "))
        if cut <= max_chars // 5:
            cut = sentence.rfind(" ", 0, max_chars)
        if cut <= 0:
            break
        out.append(sentence[: cut + 1].strip())
        sentence = sentence[cut + 1 :].strip()
    if sentence:
        out.append(sentence)
    return out


def split_units(text: str, max_chars: int = DEFAULT_MAX_CHARS) -> list[tuple[str, float]]:
    """Découpe en (morceau, pause après). Un morceau = un paragraphe entier si possible ;
    sinon des phrases entières regroupées jusqu'à max_chars, jamais coupées au milieu
    (sauf phrase isolée plus longue que max_chars)."""
    units: list[tuple[str, float]] = []
    for para in re.split(r"\n\s*\n", text):
        para = re.sub(r"\s+", " ", para).strip()
        if not para:
            continue
        pieces: list[str] = []
        current = ""
        for sentence in _sentences(para):
            for part in _cut_long_sentence(sentence, max_chars):
                if current and len(current) + 1 + len(part) > max_chars:
                    pieces.append(current)
                    current = part
                else:
                    current = f"{current} {part}".strip()
        if current:
            pieces.append(current)
        units += [(piece, UNIT_PAUSE) for piece in pieces[:-1]] + [(pieces[-1], PARAGRAPH_PAUSE)]
    return units


# ---------- Lecture ----------


class Player:
    """Une seule lecture à la fois : chaque play/stop incrémente `gen`, ce qui fait sortir la session précédente."""

    def __init__(self, engine) -> None:
        self.engine = engine
        # Vitesse de lecture : appliquée au son produit (étirement temporel), donc valable pour tout moteur.
        # Relue à chaque bloc audio (~0,8 s) : un changement en cours de lecture s'entend presque aussitôt.
        self.speed = float(os.environ.get("CLAUDE_UI_VOICE_SPEED", "1") or 1)
        self.gen = 0
        self.current: str | None = None
        self.lock = threading.Lock()
        self.synth_lock = threading.Lock()  # le modèle n'est appelé que par un thread à la fois
        self.audio_lock = threading.Lock()  # un seul flux audio ouvert à la fois

    @contextmanager
    def _output(self, sr: int):
        """Ouvre un flux sur la sortie audio *actuelle* du Mac.

        PortAudio fige la liste des périphériques à son initialisation : sans la relire,
        le son partirait sur l'ancienne sortie après avoir branché des AirPods ou un casque.
        On la relit donc avant chaque lecture, quand aucun autre flux n'est ouvert.
        """
        with self.audio_lock:
            try:
                sd._terminate()
                sd._initialize()
            except Exception:  # noqa: BLE001
                traceback.print_exc()
            log("sortie audio :", sd.query_devices(kind="output")["name"])
            with sd.OutputStream(samplerate=sr, channels=1, dtype="float32") as stream:
                yield stream

    def play(self, msg_id: str, text: str) -> None:
        with self.lock:
            self._interrupt()
            self.gen += 1
            gen = self.gen
            self.current = msg_id
        threading.Thread(target=self._session, args=(gen, msg_id, text), daemon=True).start()

    def stop(self) -> None:
        with self.lock:
            self._interrupt()
            self.gen += 1

    def _interrupt(self) -> None:
        if self.current is not None:
            emit(type="stopped", id=self.current)
            self.current = None

    def _alive(self, gen: int) -> bool:
        return self.gen == gen

    def _finish(self, gen: int, **msg) -> None:
        with self.lock:
            if self._alive(gen):
                emit(**msg)
                self.current = None

    def _session(self, gen: int, msg_id: str, text: str) -> None:
        units = split_units(text, getattr(self.engine, "max_chars", DEFAULT_MAX_CHARS))
        total = len(units)
        if not units:
            return self._finish(gen, type="error", id=msg_id, message="texte vide")
        with self.lock:
            if not self._alive(gen):
                return  # déjà remplacée par une autre lecture
            emit(type="started", id=msg_id, total=total)

        # File non bornée : le producteur ne doit jamais rester bloqué (il tient synth_lock).
        # Éléments : ("chunk", index, audio) | ("end", pause) | ("error", exc) | None (fin).
        audio_q: queue.Queue = queue.Queue()
        streaming = hasattr(self.engine, "stream")

        def produce() -> None:
            for i, (unit, pause) in enumerate(units):
                try:
                    with self.synth_lock:
                        if not self._alive(gen):
                            break
                        if streaming:
                            # le son démarre dès le premier morceau généré
                            for chunk in self.engine.stream(unit):
                                if not self._alive(gen):
                                    break
                                audio_q.put(("chunk", i, chunk))
                        else:
                            audio_q.put(("chunk", i, self.engine.synthesize(unit)))
                except Exception as err:  # noqa: BLE001
                    traceback.print_exc()
                    audio_q.put(("error", err))
                    return
                audio_q.put(("end", pause))
            audio_q.put(None)

        threading.Thread(target=produce, daemon=True).start()

        sr = self.engine.sample_rate
        block = int(sr * 0.05)  # écriture par blocs de 50 ms : un stop coupe le son quasi immédiatement
        announced = -1
        stretcher: TimeStretcher | None = None  # un par morceau de texte ; sa vitesse suit self.speed

        def write(stream, audio) -> None:
            audio = np.ascontiguousarray(audio, dtype=np.float32).reshape(-1, 1)
            for start in range(0, len(audio), block):
                if not self._alive(gen):
                    break
                stream.write(audio[start : start + block])

        try:
            with self._output(sr) as stream:
                while self._alive(gen):
                    try:
                        item = audio_q.get(timeout=0.1)
                    except queue.Empty:
                        continue
                    if item is None:
                        break
                    if item[0] == "error":
                        return self._finish(gen, type="error", id=msg_id, message=str(item[1]))
                    if item[0] == "end":
                        if stretcher is not None:
                            write(stream, stretcher.flush())  # fin du morceau étiré
                            stretcher = None
                        stream.write(np.zeros((int(sr * item[1] / self.speed), 1), dtype=np.float32))
                        continue
                    _, index, audio = item
                    if index != announced:
                        announced = index
                        with self.lock:
                            if not self._alive(gen):
                                break
                            emit(type="sentence", id=msg_id, index=index, total=total)
                    if stretcher is None:
                        stretcher = TimeStretcher(self.speed, sr)
                    stretcher.speed = self.speed  # vitesse du moment, appliquée dès ce bloc
                    write(stream, stretcher.process(audio))
                if self._alive(gen):
                    # laisse le tampon de la carte son se vider avant de fermer le flux
                    time.sleep(stream.latency)
        except Exception as err:  # noqa: BLE001
            traceback.print_exc()
            return self._finish(gen, type="error", id=msg_id, message=f"lecture audio : {err}")
        self._finish(gen, type="done", id=msg_id)


# ---------- Export en fichier ----------


def render(player: Player, msg_id: str, text: str, path: str) -> None:
    """Synthétise tout le message dans un WAV (sans le jouer), pour le partager.

    Tourne dans son propre thread ; partage synth_lock avec la lecture, morceau par morceau,
    pour qu'une lecture lancée pendant un export ne reste pas bloquée jusqu'à la fin.
    """
    try:
        import soundfile as sf

        engine = player.engine
        units = split_units(text, getattr(engine, "max_chars", DEFAULT_MAX_CHARS))
        if not units:
            raise ValueError("texte vide")
        parts: list[np.ndarray] = []
        for unit, pause in units:
            with player.synth_lock:
                audio = engine.synthesize(unit)
            parts += [np.asarray(audio, dtype=np.float32).reshape(-1), np.zeros(int(engine.sample_rate * pause), dtype=np.float32)]
        tmp = f"{path}.part"
        sf.write(tmp, np.concatenate(parts), engine.sample_rate, format="WAV")
        os.replace(tmp, path)
        emit(type="rendered", id=msg_id, path=path)
    except Exception as err:  # noqa: BLE001
        traceback.print_exc()
        emit(type="render_error", id=msg_id, message=str(err))


# ---------- Boucle principale ----------


def main() -> None:
    name = os.environ.get("CLAUDE_UI_TTS", "voxtral")
    t0 = time.time()
    try:
        engine = importlib.import_module(f"engines.{name}").Engine()
        engine.synthesize("Bonjour.")  # préchauffage : le premier appel est bien plus lent que les suivants
    except Exception as err:  # noqa: BLE001
        traceback.print_exc()
        emit(type="fatal", message=f"chargement du moteur {name} impossible : {err}")
        sys.exit(1)
    log(f"moteur {name} prêt en {time.time() - t0:.1f}s")
    emit(type="ready", engine=name, sampleRate=engine.sample_rate)

    player = Player(engine)
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            cmd = json.loads(line)
        except json.JSONDecodeError:
            log("commande illisible :", line[:200])
            continue
        if cmd.get("cmd") == "play":
            player.play(str(cmd.get("id")), str(cmd.get("text", "")))
        elif cmd.get("cmd") == "stop":
            player.stop()
        elif cmd.get("cmd") == "speed":
            try:
                player.speed = min(2.0, max(0.75, float(cmd.get("value", 1))))
            except (TypeError, ValueError):
                log("vitesse invalide :", cmd.get("value"))
        elif cmd.get("cmd") == "render":
            args = (player, str(cmd.get("id")), str(cmd.get("text", "")), str(cmd.get("path")))
            threading.Thread(target=render, args=args, daemon=True).start()
    player.stop()


if __name__ == "__main__":
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    main()
