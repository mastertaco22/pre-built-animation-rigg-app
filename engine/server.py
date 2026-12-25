"""
Helper process for Creature Auto Rigger's "Create from photo" mode.

Protocol: the app writes one JSON command per line to stdin; this process answers with one JSON
object per line on stdout. Everything libraries print goes to stderr (the app keeps it as a log).

  {"id": 1, "cmd": "info"}
  {"id": 2, "cmd": "cutout", "image": "C:/.../photo.jpg", "out": "C:/.../cutout.png",
   "foregroundRatio": 0.85, "keepBackground": false}
  {"id": 3, "cmd": "generate", "image": "C:/.../cutout.png", "out": "C:/.../model.glb",
   "texture": 1024, "remesh": "quad", "vertices": 4000}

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
    """Reports how much has been downloaded into the Hugging Face cache while the model loads."""

    def __init__(self, cmd_id) -> None:
        self.cmd_id = cmd_id
        self.stop = threading.Event()
        self.root = os.environ.get("HF_HOME") or os.path.join(os.path.expanduser("~"), ".cache", "huggingface")
        self.start_bytes = _dir_bytes(self.root) if os.path.isdir(self.root) else 0

    def run(self) -> None:
        last = -1
        while not self.stop.wait(1.0):
            now = _dir_bytes(self.root) if os.path.isdir(self.root) else 0
            mb = max(0, now - self.start_bytes) // (1024 * 1024)
            if mb != last and mb > 0:
                last = mb
                send({"id": self.cmd_id, "event": "progress", "stage": "download", "downloadedMB": int(mb)})


def main() -> None:
    from sf3d_engine import Engine, EngineError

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
            elif cmd == "cutout":
                result = engine.cutout(msg["image"], msg["out"], float(msg.get("foregroundRatio", 0.85)), bool(msg.get("keepBackground", False)))
            elif cmd == "generate":
                if engine.model is None:
                    watcher = DownloadWatcher(cmd_id)
                    threading.Thread(target=watcher.run, daemon=True).start()
                result = engine.generate(msg["image"], msg["out"], int(msg.get("texture", 1024)), str(msg.get("remesh", "quad")), int(msg.get("vertices", 4000)), progress)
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
