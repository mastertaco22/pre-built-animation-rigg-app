"""
Checks an installed engine without the (gated) model weights: the compiled SF3D parts
(texture baker, UV unwrapper), the remeshers, background removal and the server protocol.

    python selftest.py              # everything, downloads rembg's u2net model (~170 MB) once
    python selftest.py --offline    # skip background removal
    python selftest.py --generate photo.png out.glb   # also a real generation (needs HF_TOKEN
                                                      # with the SF3D license accepted)

Exit code 0 = all checks passed.
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

failures = 0


def check(ok: bool, msg: str) -> None:
    global failures
    print(("PASS  " if ok else "FAIL  ") + msg, flush=True)
    if not ok:
        failures += 1


def test_baker() -> None:
    import torch
    from sf3d_engine import patch_texture_baker

    patch_texture_baker()
    from texture_baker import TextureBaker

    baker = TextureBaker()
    uv = torch.tensor([[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0]], dtype=torch.float32)
    faces = torch.tensor([[0, 1, 2], [0, 2, 3]], dtype=torch.int64)
    devices = ["cpu"] + (["cuda"] if torch.cuda.is_available() else [])
    for dev in devices:
        rast = baker.rasterize(uv.to(dev), faces.to(dev), 64)
        mask = baker.get_mask(rast)
        cover = mask.float().mean().item()
        check(rast.device.type == dev and cover > 0.95, f"texture baker rasterizes on {dev} (coverage {cover:.3f})")
        attr = torch.tensor([[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]], dtype=torch.float32, device=dev)
        out = baker.interpolate(attr, rast, faces.to(dev))
        inside = out[mask]
        ok = out.shape == (64, 64, 3) and float(inside.min()) >= -1e-4 and float(inside.max()) <= 1 + 1e-4
        check(ok, f"texture baker interpolates on {dev}")


def test_mesh() -> None:
    import torch
    import trimesh
    from sf3d_engine import add_sf3d_to_path

    add_sf3d_to_path()
    from sf3d.models.mesh import Mesh

    sphere = trimesh.creation.icosphere(subdivisions=4)
    v = torch.tensor(sphere.vertices, dtype=torch.float32)
    f = torch.tensor(sphere.faces, dtype=torch.int64)
    tri = Mesh(v, f).triangle_remesh(triangle_vertex_count=600)
    check(200 < tri.v_pos.shape[0] < 1500, f"triangle remesher (gpytoolbox): {sphere.vertices.shape[0]} -> {tri.v_pos.shape[0]} vertices")
    quad = Mesh(v, f).quad_remesh(quad_vertex_count=600)
    check(200 < quad.v_pos.shape[0] < 1500, f"quad remesher (instant meshes): {quad.v_pos.shape[0]} vertices")
    quad.unwrap_uv()
    uv = quad.v_tex
    ok = uv is not None and uv.shape[0] == quad.v_pos.shape[0] and float(uv.min()) >= -1e-4 and float(uv.max()) <= 1 + 1e-4
    check(ok, f"UV unwrapper: {quad.t_pos_idx.shape[0]} triangles unwrapped into 0..1")


def test_imports() -> None:
    from sf3d_engine import add_sf3d_to_path

    add_sf3d_to_path()
    t0 = time.time()
    import sf3d.system  # noqa: F401 - imports transformers, open_clip, the baker, the unwrapper

    check(True, f"SF3D code imports ({time.time() - t0:.1f}s)")


def make_test_photo(path: str) -> None:
    from PIL import Image, ImageDraw

    img = Image.new("RGB", (512, 512), (245, 245, 240))
    d = ImageDraw.Draw(img)
    d.ellipse((150, 120, 360, 330), fill=(200, 60, 40))
    d.rectangle((210, 300, 300, 450), fill=(40, 90, 200))
    img.save(path)


def test_cutout(tmp: str) -> None:
    import numpy as np
    from PIL import Image
    from sf3d_engine import Engine

    photo = os.path.join(tmp, "photo.png")
    make_test_photo(photo)
    out = os.path.join(tmp, "cutout.png")
    res = Engine().cutout(photo, out)
    a = np.array(Image.open(out))[:, :, 3]
    ok = a[0, 0] < 10 and a[a.shape[0] // 2, a.shape[1] // 2] > 200
    check(ok, f"background removal (rembg): subject kept, background transparent ({res['coverage']:.2f} of the photo)")


def test_server(tmp: str) -> None:
    proc = subprocess.Popen([sys.executable, "-u", os.path.join(HERE, "server.py")], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
    ready = json.loads(proc.stdout.readline())
    check(ready.get("event") == "ready", "server starts and says ready")
    proc.stdin.write(json.dumps({"id": 1, "cmd": "info"}) + "\n")
    proc.stdin.flush()
    info = json.loads(proc.stdout.readline())
    check(info.get("id") == 1 and info.get("ok") is True and info["result"]["device"] in ("cpu", "cuda"), f"server info: {info.get('result')}")
    proc.stdin.write(json.dumps({"id": 2, "cmd": "nope"}) + "\n")
    proc.stdin.flush()
    bad = json.loads(proc.stdout.readline())
    check(bad.get("ok") is False and bad.get("code") == "protocol", "server rejects unknown commands")
    proc.stdin.write(json.dumps({"id": 3, "cmd": "quit"}) + "\n")
    proc.stdin.flush()
    proc.wait(timeout=30)


def test_generate(photo: str, out: str, tmp: str) -> None:
    import trimesh
    from sf3d_engine import Engine

    eng = Engine()
    cut = os.path.join(tmp, "gen-cutout.png")
    eng.cutout(photo, cut)
    res = eng.generate(cut, out, 1024, "quad", 4000, lambda stage, extra: print(stage, extra, flush=True))
    scene = trimesh.load(out)
    geoms = list(scene.geometry.values()) if hasattr(scene, "geometry") else [scene]
    tex = any(getattr(getattr(g.visual, "material", None), "baseColorTexture", None) is not None for g in geoms)
    check(res["vertices"] > 100 and tex, f"generated {out}: {res}")


def main() -> int:
    args = sys.argv[1:]
    with tempfile.TemporaryDirectory() as tmp:
        test_imports()
        test_baker()
        test_mesh()
        if "--offline" not in args:
            test_cutout(tmp)
        test_server(tmp)
        if "--generate" in args:
            i = args.index("--generate")
            test_generate(args[i + 1], args[i + 2], tmp)
    print("Selftest: " + ("all checks passed." if failures == 0 else f"{failures} check(s) failed."), flush=True)
    return 0 if failures == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
