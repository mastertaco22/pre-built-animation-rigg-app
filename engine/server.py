"""
Helper process for Creature Auto Rigger's "Create from photo" mode (Hunyuan3D 2.0).

Protocol: the app writes one JSON command per line to stdin; this process answers with one JSON
object per line on stdout. Everything libraries print goes to stderr (the app keeps it as a log).

  {"id": 1, "cmd": "info"}
  {"id": 2, "cmd": "download"}                               (models, about 17.5 GB, once)
  {"id": 2, "cmd": "download", "views": true}                (the shape model for side and back pictures, about 5 GB)
  {"id": 3, "cmd": "cutout", "image": "C:/.../photo.jpg", "out": "C:/.../cutout.png",
   "keepBackground": false}
  {"id": 4, "cmd": "generate", "image": "C:/.../cutout.png", "out": "C:/.../model.glb",
   "faces": 3400, "texture": 2048, "textured": true, "seed": 1234, "octree": 256,
   "views": {"left": "C:/.../view-left.png", "back": "..."}}    (optional: left, back, right)

Replies: {"id": 3, "event": "progress", "stage": "...", "message": "..."} (any number of them),
then {"id": 3, "ok": true, "result": {...}} or {"id": 3, "ok": false, "code": "...", "error": "..."}.
"""
from __future__ import annotations

import json
import os
import sys
import threading
import traceback

# Keep a private copy of stdout for the protocol and send every other print (Python or C) to stderr.
_proto = os.fdopen(os.dup(1), "w", encoding="utf-8", buffering=1)
os.dup2(2, 1)
sys.stdout = sys.stderr

_lock = threading.Lock()


def send(obj) -> None:
    with _lock:
        _proto.write(json.dumps(obj) + "\n")
        _proto.flush()


def _dir_bytes(path: str) -> int:
    total = 0
    for root, _dirs, files in os.walk(path):
        for f in files:
            try:
                total += os.path.getsize(os.path.join(root, f))
            except OSError:
                pass
    return total


class DownloadWatcher:
    """Reports how much has been written into the models folder while the models download."""

    def __init__(self, cmd_id, total_mb=None, folders=None) -> None:
        self.cmd_id = cmd_id
        self.total_mb = total_mb
        self.stop = threading.Event()
        self.root = os.environ.get("HY3DGEN_MODELS") or os.path.join(os.path.expanduser("~"), ".cache", "hy3dgen")
        self.folders = [os.path.join(self.root, f) for f in folders] if folders else [self.root]

    def run(self) -> None:
        last = -1
        while not self.stop.wait(1.0):
            now = sum(_dir_bytes(f) for f in self.folders if os.path.isdir(f))
            # Everything in the models folder(s) counts, so a resumed download continues the bar.
            mb = now // (1024 * 1024)
            if mb != last and mb > 0:
                last = mb
                send({"id": self.cmd_id, "event": "progress", "stage": "download", "downloadedMB": int(mb),
                      "totalMB": self.total_mb, "message": "Downloading the models…"})


def main() -> None:
    from hunyuan_engine import VIEWS_DOWNLOADS, Engine, EngineError, download_models, download_size_mb

    engine = Engine()
    send({"event": "ready", "pid": os.getpid()})
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            msg = json.loads(line)
        except json.JSONDecodeError:
            send({"ok": False, "code": "protocol", "error": "Not JSON"})
            continue
        cmd_id = msg.get("id")
        cmd = msg.get("cmd")

        def progress(stage, extra, _id=cmd_id):
            send({"id": _id, "event": "progress", "stage": stage, **extra})

        watcher = None
        try:
            if cmd == "info":
                result = engine.info()
            elif cmd == "download":
                wanted = VIEWS_DOWNLOADS if msg.get("views") else None
                watcher = DownloadWatcher(cmd_id, download_size_mb(wanted), wanted and [
                    os.path.join(*VIEWS_DOWNLOADS[0][0].split("/")),
                    os.path.join(*VIEWS_DOWNLOADS[1][0].split("/"), os.path.dirname(VIEWS_DOWNLOADS[1][1][0]))])
                threading.Thread(target=watcher.run, daemon=True).start()
                download_models(progress, wanted)
                result = engine.info()
            elif cmd == "cutout":
                result = engine.cutout(msg["image"], msg["out"], bool(msg.get("keepBackground", False)),
                                       upscale=bool(msg.get("upscale", True)), tidy=bool(msg.get("tidy", True)),
                                       source_out=msg.get("sourceOut"))
            elif cmd == "generate":
                result = engine.generate(
                    msg["image"], msg["out"],
                    faces=int(msg.get("faces", 3400)), texture=int(msg.get("texture", 2048)),
                    textured=bool(msg.get("textured", True)), seed=int(msg.get("seed", 1234)),
                    octree=int(msg.get("octree", 256)), progress=progress,
                    photo_match=bool(msg.get("photoMatch", True)),
                    clean_colors=bool(msg.get("cleanColors", True)),
                    mirror_hidden=bool(msg.get("mirrorHidden", True)), views=msg.get("views"))
            elif cmd == "quit":
                send({"id": cmd_id, "ok": True, "result": None})
                return
            else:
                raise EngineError("protocol", f"Unknown command {cmd!r}")
            send({"id": cmd_id, "ok": True, "result": result})
        except EngineError as e:
            send({"id": cmd_id, "ok": False, "code": e.code, "error": str(e)})
        except Exception as e:  # noqa: BLE001 - reported to the app, details in the log
            traceback.print_exc()
            send({"id": cmd_id, "ok": False, "code": "internal", "error": f"{type(e).__name__}: {e}"})
        finally:
            if watcher is not None:
                watcher.stop.set()


if __name__ == "__main__":
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    main()
