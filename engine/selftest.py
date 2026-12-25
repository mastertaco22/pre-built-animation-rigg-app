"""
Checks an installed photo-to-3D engine (Hunyuan3D 2.0).

    python selftest.py                       # native parts, mesh tools, background removal, server
    python selftest.py --offline             # skip background removal (downloads u2net, 170 MB, once)
    python selftest.py --generate photo.png out.glb [--shape-only] [--faces 3400] [--texture 2048]
                                             # a real generation (models must be downloaded)

Exit code 0 = all checks passed. Needs the same environment variables the app sets:
HY3D_SRC (Hunyuan3D-2 source) and HY3DGEN_MODELS (models folder).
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


def test_imports() -> None:
    from hunyuan_engine import add_source_to_path

    add_source_to_path()
    t0 = time.time()
    import hy3dgen.shapegen  # noqa: F401
    import hy3dgen.texgen  # noqa: F401 - imports custom_rasterizer and mesh_processor

    check(True, f"Hunyuan3D code imports ({time.time() - t0:.1f}s)")
    from hy3dgen.texgen.differentiable_renderer import mesh_processor

    native = mesh_processor.__file__.endswith((".pyd", ".so"))
    check(native, f"mesh_processor is the compiled module ({os.path.basename(mesh_processor.__file__)})")


def test_rasterizer() -> None:
    import torch
    import custom_rasterizer as cr

    # Two triangles covering the middle of a 64x64 image (clip space, w = 1).
    v = torch.tensor([[-0.5, -0.5, 0.5, 1], [0.5, -0.5, 0.5, 1], [0.5, 0.5, 0.5, 1], [-0.5, 0.5, 0.5, 1]], dtype=torch.float32)
    f = torch.tensor([[0, 1, 2], [0, 2, 3]], dtype=torch.int32)
    devices = ["cpu"] + (["cuda"] if torch.cuda.is_available() else [])
    for dev in devices:
        findices, barycentric = cr.rasterize(v.to(dev)[None], f.to(dev), (64, 64))
        cover = (findices > 0).float().mean().item()
        check(0.15 < cover < 0.35, f"custom_rasterizer on {dev}: {cover:.2f} of the image covered (expected ~0.25)")


def test_mesh_tools() -> None:
    import trimesh
    from hunyuan_engine import add_source_to_path

    add_source_to_path()
    from hy3dgen.shapegen import DegenerateFaceRemover, FaceReducer, FloaterRemover
    from hy3dgen.texgen.utils.uv_warp_utils import mesh_uv_wrap

    sphere = trimesh.creation.icosphere(subdivisions=5)
    floater = trimesh.creation.icosphere(subdivisions=1, radius=0.05)
    floater.apply_translation([3, 0, 0])
    mesh = trimesh.util.concatenate([sphere, floater])
    mesh = FloaterRemover()(mesh)
    mesh = DegenerateFaceRemover()(mesh)
    check(len(mesh.faces) == len(sphere.faces), f"floater removal: {len(sphere.faces) + len(floater.faces)} -> {len(mesh.faces)} faces")
    low = FaceReducer()(mesh, max_facenum=3400)
    check(2500 <= len(low.faces) <= 3400, f"low poly reduction: {len(mesh.faces)} -> {len(low.faces)} faces (target 3,400)")
    low = mesh_uv_wrap(low)
    uv = low.visual.uv
    check(uv is not None and uv.min() >= 0 and uv.max() <= 1, f"UV unwrap (xatlas): {len(low.vertices)} vertices with UVs")


def test_low_memory_parts() -> None:
    import gc
    import weakref

    import hunyuan_engine as h

    h.need_memory(0.1, "the self-test")  # must not raise on a working PC
    try:
        h.need_memory(10_000, "a huge model")
        check(False, "memory check refuses when there is not enough free memory")
    except h.EngineError as e:
        check(e.code == "ram", f"memory check refuses with advice: {e}")

    class Model:
        def __call__(self, x):
            return x * 2

    refs = []

    def build():
        m = Model()
        refs.append(weakref.ref(m))
        return m

    stages = []
    od = h.OnDemandModel("test model", 0.1, build, lambda stage, extra: stages.append(stage))
    out = od(21)
    gc.collect()
    check(out == 42 and refs[0]() is None and stages == ["load", "texture"],
          "on-demand texture model: loaded for its step, freed afterwards")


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
    from hunyuan_engine import Engine

    photo = os.path.join(tmp, "photo.png")
    make_test_photo(photo)
    out = os.path.join(tmp, "cutout.png")
    res = Engine().cutout(photo, out)
    a = np.array(Image.open(out))[:, :, 3]
    ok = a[0, 0] < 10 and a[a.shape[0] // 2, a.shape[1] // 2] > 200
    check(ok, f"background removal (rembg): subject kept, background transparent ({res['coverage']:.2f} of the photo)")


def test_server() -> None:
    proc = subprocess.Popen([sys.executable, "-u", os.path.join(HERE, "server.py")], stdin=subprocess.PIPE,
                            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
    ready = json.loads(proc.stdout.readline())
    check(ready.get("event") == "ready", "server starts and says ready")

    def ask(obj):
        proc.stdin.write(json.dumps(obj) + "\n")
        proc.stdin.flush()
        return json.loads(proc.stdout.readline())

    info = ask({"id": 1, "cmd": "info"})
    check(info.get("id") == 1 and info.get("ok") is True and "usable" in info["result"], f"server info: {info.get('result')}")
    bad = ask({"id": 2, "cmd": "nope"})
    check(bad.get("ok") is False and bad.get("code") == "protocol", "server rejects unknown commands")
    bad = ask({"id": 3, "cmd": "generate", "image": "x.png", "out": "y.glb", "texture": 333})
    check(bad.get("ok") is False and bad.get("code") in ("args", "models"), f"server checks generate options ({bad.get('code')})")
    ask({"id": 4, "cmd": "quit"})
    proc.wait(timeout=30)


def test_generate(photo: str, out: str, tmp: str, textured: bool, faces: int, texture: int) -> None:
    import trimesh
    from hunyuan_engine import Engine

    eng = Engine()
    cut = os.path.join(tmp, "gen-cutout.png")
    eng.cutout(photo, cut)
    res = eng.generate(cut, out, faces=faces, texture=texture, textured=textured, seed=1234, octree=256,
                       progress=lambda stage, extra: print("  ", stage, extra.get("message", extra), flush=True))
    scene = trimesh.load(out)
    geoms = list(scene.geometry.values()) if hasattr(scene, "geometry") else [scene]
    tris = sum(len(g.faces) for g in geoms)
    ok = 0.5 * faces <= tris <= faces * 1.05
    if textured:
        tex = any(getattr(getattr(g.visual, "material", None), "baseColorTexture", None) is not None for g in geoms)
        ok = ok and tex
    check(ok, f"generated {out}: {res}")


def main() -> int:
    args = sys.argv[1:]

    def opt(name, default):
        return type(default)(args[args.index(name) + 1]) if name in args else default

    def guarded(fn, *a):
        try:
            fn(*a)
        except Exception as e:  # noqa: BLE001 - a crash is a failed check; the others still run
            import traceback

            traceback.print_exc()
            check(False, f"{fn.__name__}: {type(e).__name__}: {e}")

    with tempfile.TemporaryDirectory() as tmp:
        guarded(test_imports)
        guarded(test_rasterizer)
        guarded(test_mesh_tools)
        guarded(test_low_memory_parts)
        if "--offline" not in args:
            guarded(test_cutout, tmp)
        guarded(test_server)
        if "--generate" in args:
            i = args.index("--generate")
            guarded(test_generate, args[i + 1], args[i + 2], tmp, "--shape-only" not in args, opt("--faces", 3400), opt("--texture", 2048))
    print("Selftest: " + ("all checks passed." if failures == 0 else f"{failures} check(s) failed."), flush=True)
    return 0 if failures == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
