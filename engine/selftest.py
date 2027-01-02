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
    import numpy as np
    import trimesh
    import hunyuan_engine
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

    # Crumbs in the air go; a bead lying against the body and a big separate part stay.
    def ball(radius: float, x: float):
        b = trimesh.creation.icosphere(subdivisions=2, radius=radius)
        b.apply_translation([x, 0, 0])
        return b

    parts = [ball(1.0, 0), ball(0.08, 1.4), ball(0.08, 1.07), ball(0.5, -2.5)]
    left = hunyuan_engine.drop_floating(trimesh.util.concatenate(parts))
    check(len(left.faces) == 3 * len(parts[0].faces) and abs(left.bounds[1][0] - 1.15) < 0.01,
          f"floating crumbs: {len(parts) * len(parts[0].faces)} -> {len(left.faces)} triangles")

    # glTF reads a missing metallicFactor as solid metal.
    from PIL import Image

    skin = trimesh.creation.box()
    skin.visual = trimesh.visual.TextureVisuals(uv=np.zeros((len(skin.vertices), 2)), image=Image.new("RGB", (4, 4), (200, 30, 30)))
    hunyuan_engine.not_metal(skin)
    data = skin.export(file_type="glb")
    material = json.loads(data[20:20 + int.from_bytes(data[12:16], "little")])["materials"][0]["pbrMetallicRoughness"]
    check(material.get("metallicFactor") == 0 and "baseColorTexture" in material
          and min(material.get("baseColorFactor", [1])) == 1, f"the texture is not marked as metal or tinted ({material})")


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


def test_photo_bake() -> None:
    """The photo-keeping bake (photo_bake.py) on synthetic data: no AI models needed."""
    import cv2
    import numpy as np
    import torch
    import trimesh

    import photo_bake
    from hunyuan_engine import add_source_to_path

    # Lining up: the same blob, photographed smaller and off-centre.
    sil = np.zeros((256, 256), bool)
    cv2.ellipse(sil.view(np.uint8), (128, 140), (60, 90), 0, 0, 360, 1, -1)
    sil[40:70, 110:146] = True  # a "head" so the shape is not symmetric top to bottom
    rgba = np.zeros((300, 300, 4), np.uint8)
    small = cv2.resize(sil.astype(np.uint8) * 255, (180, 180), interpolation=cv2.INTER_NEAREST)
    rgba[50:230, 90:270, 3] = small
    rgba[..., :3] = 200
    _, cover, iou = photo_bake.align_photo(rgba, sil)
    check(iou > 0.95, f"photo alignment: overlap {iou:.3f} after scale and shift (expected > 0.95)")

    # Colour matching recovers a known colour change.
    rng = np.random.default_rng(1)
    src = rng.uniform(0.1, 0.9, (5000, 3))
    a_true = np.array([[1.1, 0.05, 0.0], [0.0, 0.9, 0.1], [0.05, 0.0, 1.2]])
    dst = src @ a_true.T + np.array([0.02, -0.03, 0.01])
    a, b = photo_bake.fit_color_transform(src, dst)
    err = float(np.abs(src @ a.T + b - dst).mean())
    check(err < 0.01, f"colour matching: error {err:.4f} after fitting (expected < 0.01)")

    # Per-colour correction: purple spikes become pink, the green body stays green.
    green, purple, pink = np.array([0.3, 0.7, 0.3]), np.array([0.55, 0.25, 0.7]), np.array([0.9, 0.35, 0.55])
    src = np.concatenate([green + rng.normal(0, 0.02, (30000, 3)), purple + rng.normal(0, 0.02, (10000, 3))])
    dst = np.concatenate([src[:30000], pink + (src[30000:] - purple)])
    centers, offsets = photo_bake.fit_palette(np.clip(src, 0, 1), np.clip(dst, 0, 1))
    out = photo_bake.apply_palette(np.stack([green, purple]), centers, offsets)
    check(np.abs(out[0] - green).max() < 0.03 and np.abs(out[1] - pink).max() < 0.08,
          f"per-colour correction: green {np.round(out[0], 2)} (stays), purple -> {np.round(out[1], 2)} (pink {pink})")

    # Clean colours: blotches flattened (measured on lightness, which the saturation lift leaves alone),
    # the edge between two colours and a small highlight kept.
    rng = np.random.default_rng(0)
    tex = np.zeros((1024, 1024, 3), np.float32)
    tex[:, :512] = (90, 170, 70)
    tex[:, 512:] = (210, 60, 130)
    blotches = cv2.GaussianBlur(rng.normal(0, 1, tex.shape).astype(np.float32), (0, 0), 4)
    noisy = np.clip(tex + blotches * (10 / blotches.std()), 0, 255).astype(np.uint8)
    noisy[200:212, 200:212] = 255  # an eye's highlight
    clean = photo_bake.clean_texture(noisy)
    lightness = lambda im: float(cv2.cvtColor(im, cv2.COLOR_RGB2LAB)[:, 260:460, 0].astype(np.float32).std())
    before, after = lightness(noisy), lightness(clean)
    edge = float(np.abs(clean[:, 500:506].astype(np.float32).mean((0, 1)) - clean[:, 518:524].astype(np.float32).mean((0, 1))).max())
    check(after < 0.6 * before and edge > 100 and clean[205, 205].min() > 200,
          f"clean colours: blotchiness {before:.1f} -> {after:.1f}, edge kept ({edge:.0f}), "
          f"highlight kept ({clean[205, 205].min()})")

    # Where the photo is painted on, its own drawing (scales, fur) is kept instead of flattened.
    share = np.zeros((1024, 1024), np.float32)
    share[600:] = 1
    kept = photo_bake.clean_texture(noisy, share)
    part = lambda im, rows: float(cv2.cvtColor(im, cv2.COLOR_RGB2LAB)[rows, 100:460, 0].astype(np.float32).std())
    photo_part, painted_part = slice(700, 1000), slice(260, 500)
    check(part(kept, photo_part) > 0.8 * part(noisy, photo_part) and part(kept, painted_part) < 0.6 * part(noisy, painted_part),
          f"clean colours keep the photo's detail: {part(noisy, photo_part):.1f} -> {part(kept, photo_part):.1f} on the photo's part, "
          f"{part(noisy, painted_part):.1f} -> {part(kept, painted_part):.1f} on the painted part")

    # Local correction: a photo shifted by 4 pixels is moved back onto the view.
    view = np.zeros((256, 256, 3), np.float32)
    cv2.circle(view, (128, 128), 70, (0.2, 0.4, 0.8), -1)
    cv2.circle(view, (110, 110), 12, (1, 1, 1), -1)
    shifted = np.roll(view, (4, 4), axis=(0, 1))
    fixed, _, _ = photo_bake.refine_with_flow(shifted, np.ones((256, 256), np.float32), view)
    before, after = float(np.abs(shifted - view).mean()), float(np.abs(fixed - view).mean())
    check(after < 0.5 * before, f"optical-flow correction: error {before:.4f} -> {after:.4f}")

    add_source_to_path()
    from hy3dgen.texgen.differentiable_renderer.mesh_render import MeshRender
    from hy3dgen.texgen.utils.uv_warp_utils import mesh_uv_wrap
    from PIL import Image

    dev = "cuda" if torch.cuda.is_available() else "cpu"

    # Finding the photo's camera: a lopsided model photographed from the side and above.
    body = trimesh.creation.box(extents=[1.2, 0.5, 0.7])
    head = trimesh.creation.icosphere(subdivisions=2, radius=0.3)
    head.apply_translation([0.6, 0.1, 0.45])
    tail = trimesh.creation.box(extents=[0.6, 0.15, 0.15])
    tail.apply_translation([-0.85, 0.0, 0.1])
    model = trimesh.util.concatenate([body, head, tail])
    render = MeshRender(default_resolution=256, texture_size=256, device=dev)
    render.load_mesh(mesh_uv_wrap(model))
    seen = photo_bake.silhouette(render, 20, 40, 256)
    shot = np.zeros((256, 256, 4), np.uint8)
    shot[seen] = [200, 120, 90, 255]
    elev, azim, iou, _, _, _ = photo_bake.find_photo_view(render, shot)
    check(iou > 0.95, f"photo camera search: found elevation {elev:g}, azimuth {azim:g} "
                      f"(photo taken at 20, 40), outline overlap {iou:.3f}")
    # The same photo, small (a 120-pixel screenshot): it must be placed at its own size.
    small = cv2.resize(shot, (120, 120), interpolation=cv2.INTER_AREA)
    small[..., 3] = np.where(small[..., 3] > 127, 255, 0)
    elev, azim, iou, _, _, _ = photo_bake.find_photo_view(render, small)
    check(iou > 0.9 and abs(azim - 40) <= 10, f"photo camera search, small photo (120 px): found elevation {elev:g}, "
                                              f"azimuth {azim:g}, outline overlap {iou:.3f}")

    # A photo taken from close by (big near foot, small far one): a flat view cannot line up with it.
    near = photo_bake.silhouette(render, 10, 40, 256, 0.45)
    shot = np.zeros((256, 256, 4), np.uint8)
    shot[near] = [200, 120, 90, 255]
    flat = max(photo_bake.fit_photo(photo_bake._photo_alpha(shot)[0], photo_bake.silhouette(render, e, a, 256))[0]
               for e in (5, 10, 15) for a in (35, 40, 45))
    elev, azim, iou, _, _, lens = photo_bake.find_photo_view(render, shot)
    check(iou > 0.95 and lens > 0.2 and iou > flat, f"photo camera search, photo with perspective: found elevation {elev:g}, azimuth {azim:g}, "
                                      f"perspective {lens:g} (taken at 10, 40, 0.45), overlap {iou:.3f} (flat {flat:.3f})")
    # What is painted on through that camera is seen in the same place through it.
    ys, xs = np.mgrid[0:256, 0:256] / 255.0
    picture = np.stack([xs, ys, 1 - xs], -1).astype(np.float32)
    baked, cos, _ = photo_bake.back_project(render, picture, 10, 40, 0.45)
    again = photo_bake.render_texture(render, baked, 10, 40, 256, 0.45)
    facing = photo_bake.render_texture(render, (cos > 0.6).float().repeat(1, 1, 3), 10, 40, 256, 0.45)[..., 0] > 0.99
    off = float(np.abs(again - picture)[facing].mean())
    check(facing.sum() > 2000 and off < 0.03, f"photo projected with perspective lands where the photo shows it (error {off:.3f})")

    # Front or back: a box looks the same from 35 degrees and from 145; its colours do not. A photo
    # from 35 must be put at 35 (the wrong side repaints the whole model with the photo's colours).
    render = MeshRender(default_resolution=256, texture_size=256, device=dev)
    render.load_mesh(mesh_uv_wrap(trimesh.creation.box(extents=[0.6, 0.6, 1.0])))
    elevs, azims, weights = [0, 0, 0, 0, 90, -90], [0, 90, 180, 270, 0, 180], [1, 0.1, 0.5, 0.1, 0.05, 0.05]
    sides = [(220, 40, 40), (40, 180, 60), (40, 60, 220), (230, 200, 40), (200, 200, 200), (90, 90, 90)]
    views = [Image.new("RGB", (256, 256), c) for c in sides]
    painted, _, _ = photo_bake.bake(render, views, elevs, azims, weights, 4, None)
    shot = np.zeros((256, 256, 4), np.uint8)
    shot[..., :3] = (np.clip(photo_bake.render_texture(render, painted, 0, 35, 256), 0, 1) * 255).astype(np.uint8)
    shot[..., 3] = photo_bake.silhouette(render, 0, 35, 256) * 255
    twin = photo_bake.fit_photo(photo_bake._photo_alpha(shot)[0], photo_bake.silhouette(render, 0, 145, photo_bake.FIT))[0]
    elev, azim, iou, _, like, _ = photo_bake.find_photo_view(render, shot, texture=painted)
    check(abs(azim - 35) <= 5 and like > 0.9,
          f"photo camera search, front or back: found azimuth {azim:g} (photo taken at 35; outline from 145 "
          f"overlaps {twin:.2f} too), colours alike on {like:.0%}")

    # A photo full of contrast (glowing crystals on dark scales) that the painted views only roughly
    # follow is still used; one with nothing to do with the model is not.
    patchy = [Image.fromarray(cv2.resize(np.random.default_rng(20 + i).integers(0, 256, (5, 5, 3), np.uint8),
                                         (256, 256), interpolation=cv2.INTER_NEAREST)) for i in range(6)]
    patchwork, _, _ = photo_bake.bake(render, patchy, elevs, azims, weights, 4, None)
    shot_colors = photo_bake.render_texture(render, patchwork, 0, 35, 256)
    speckle = cv2.GaussianBlur(np.random.default_rng(6).normal(0, 1, (256, 256, 1)).astype(np.float32), (0, 0), 1.5)[..., None]
    crystal = shot.copy()
    crystal[..., :3] = (np.clip(shot_colors + speckle / speckle.std() * 0.2, 0, 1) * 255).astype(np.uint8)
    _, _, info = photo_bake.bake(render, patchy, elevs, azims, weights, 4, crystal)
    check(info["used"] == "projected" and info["color_error_fitted"] > photo_bake.MAX_COLOR_ERROR,
          f"photo with strong contrast used: {info['used']} (colour error {info['color_error_fitted']}, "
          f"contrast {info['photo_contrast']})")
    other = shot.copy()
    patches = np.random.default_rng(7).random((6, 6, 3)).astype(np.float32)
    other[..., :3] = (cv2.resize(patches, (256, 256), interpolation=cv2.INTER_NEAREST) * 255).astype(np.uint8)
    _, _, info = photo_bake.bake(render, views, elevs, azims, weights, 4, other)
    check(info["used"] == "no", f"unrelated photo not used ({info.get('reason', '')})")

    # Mirroring the hidden side: a symmetric creature (body, head, tail; y is up in a GLB) painted
    # green on the photo's side and magenta on the other gets green on both; a lopsided one is left.
    body = trimesh.creation.box(extents=[1.2, 0.7, 0.5])
    head = trimesh.creation.icosphere(subdivisions=3, radius=0.3)
    head.apply_translation([0.6, 0.45, 0.0])
    tail = trimesh.creation.box(extents=[0.6, 0.15, 0.15])
    tail.apply_translation([-0.85, 0.1, 0.0])
    render = MeshRender(default_resolution=256, texture_size=256, device=dev)
    render.load_mesh(mesh_uv_wrap(trimesh.util.concatenate([body, head, tail])))
    pos = photo_bake._texel_features(render, render.vtx_pos)
    covered = photo_bake._texel_features(render, torch.ones_like(render.vtx_pos[:, :1]))[..., 0] > 0.5
    # The renderer's y is the creature's left-right axis; the camera at azimuth 0 sees one flank.
    _, cos_a, _ = render.back_project(np.ones((256, 256, 1), np.float32), 0, 0)
    seen_a = (cos_a[..., 0] > 0.6) & covered
    side = pos[..., 1] * (1 if float(pos[..., 1][seen_a].mean()) > 0 else -1)  # > 0: the photo's side
    green, magenta = torch.tensor([0.2, 0.7, 0.3], device=pos.device), torch.tensor([0.8, 0.2, 0.7], device=pos.device)
    tex = torch.where((side > 0)[..., None], green, magenta)
    mask = covered[..., None].clone()
    sil = photo_bake.silhouette(render, 0, 180, 256)
    hidden_before = float((photo_bake.render_texture(render, tex, 0, 180, 256)[sil][:, 1] > 0.5).mean())
    out, _, info = photo_bake.mirror_hidden_side(render, tex, mask, 0, 0)
    view = photo_bake.render_texture(render, out, 0, 180, 256)
    green_share = float((view[sil][:, 1] > 0.5).mean())
    check(info.get("symmetric", 0) > 0.9 and green_share > 0.85,
          f"hidden side mirrored: green on {green_share:.0%} of the hidden side (was {hidden_before:.0%}), "
          f"model {info.get('symmetric', 0):.0%} symmetric")
    # What the photo clearly shows is never painted over, also where it shows both sides of the
    # creature (a three-quarter photo): a painted face is rarely exactly symmetric on the model, so
    # copying one side over the other gives half a second eye beside the first.
    noise = torch.tensor(np.random.default_rng(5).random((256, 256, 3)), dtype=torch.float32, device=pos.device)
    changed, both_sides = 0.0, 1.0
    for azim in (30, 60, 80):
        _, cos_q, _ = render.back_project(np.ones((256, 256, 1), np.float32), 0, azim)
        shown = (cos_q[..., 0] > photo_bake.MIRROR_HIDDEN[1]) & covered
        left = float((pos[..., 1][shown] > 0).float().mean())
        both_sides = min(both_sides, max(left, 1 - left))
        out, _, _ = photo_bake.mirror_hidden_side(render, noise, mask, 0, azim)
        changed = max(changed, float((out - noise)[shown].abs().max()))
    check(changed == 0.0 and both_sides < 0.95,
          f"mirroring leaves what the photo clearly shows as it is (largest change {changed:.3f})")
    # Both halves alike: a patterned photo half and a plain other half; afterwards the other half has
    # the pattern's mirror image (so both eyes match) and the photo's half is untouched.
    for azim in (30, 60):
        _, cos_q, _ = render.back_project(np.ones((256, 256, 1), np.float32), 0, azim)
        shown = (cos_q[..., 0] > 0.9) & covered
        half = pos[..., 1] * (1 if float(pos[..., 1][shown].mean()) > 0 else -1)
        waves = lambda p: 0.5 + 0.4 * torch.sin(torch.stack([p[..., 0], p[..., 1].abs(), p[..., 2]], -1) * 6)
        pattern = waves(pos)
        tex = torch.where((half > 0)[..., None], pattern, magenta)
        out, _, info = photo_bake.match_halves(render, tex, mask, 0, azim)
        weak, good = covered & (half < -0.03), covered & (half > 0.03)
        off_before, off_after = (float((t - pattern)[weak].abs().mean()) for t in (tex, out))
        check(info["matched"] > 0.9 and off_after < 0.2 * off_before and torch.equal(out[good], tex[good]),
              f"both halves alike, photo from {azim}: {info['matched']:.0%} matched, difference {off_before:.3f} -> {off_after:.3f}, "
              "the photo's half unchanged")
    # The share of the photo travels along as a fourth channel.
    out4, _, _ = photo_bake.mirror_sides(render, torch.cat([tex, (half > 0)[..., None].float()], -1), mask, 0, azim)
    check(out4.shape[-1] == 4 and float(out4[..., 3][weak].mean()) > 0.8, "mirrored parts count as painted from the photo")

    # A spot no view painted (black) is never copied as if it were a colour.
    holes = torch.rand(mask.shape, device=pos.device, generator=torch.Generator(device=pos.device).manual_seed(1)) < 0.4
    holed, holed_mask = torch.where(holes, torch.zeros_like(pattern), pattern), mask & ~holes
    for mirror in (photo_bake.mirror_hidden_side, photo_bake.match_halves):
        out, out_mask, _ = mirror(render, holed, holed_mask, 0, azim)
        dark = int(((out.max(-1).values < 0.05) & (pattern.max(-1).values > 0.1) & out_mask[..., 0] & covered).sum())
        check(dark == 0, f"{mirror.__name__}: unpainted spots are left to be filled in ({dark} black texels marked as painted)")

    # A lopsided rock (the hull of random points) has no mirror plane.
    rock = trimesh.convex.convex_hull(np.random.default_rng(3).normal(size=(14, 3)) * [1.0, 0.6, 0.8])
    rock = rock.subdivide().subdivide()
    render = MeshRender(default_resolution=256, texture_size=256, device=dev)
    render.load_mesh(mesh_uv_wrap(rock))
    tex = torch.full((256, 256, 3), 0.5, device=pos.device)
    out, _, info = photo_bake.mirror_hidden_side(render, tex, torch.ones(256, 256, 1, dtype=torch.bool, device=pos.device), 0, 0)
    check(info.get("mirrored") == 0.0, f"a lopsided model is not mirrored (symmetric on {info.get('symmetric', 0):.0%})")

    # Seams: a sphere whose texture islands are each painted a different colour has hard colour steps
    # along every seam; levelling them must make both sides of each seam (nearly) the same.
    render = MeshRender(default_resolution=256, texture_size=256, device=dev)
    render.load_mesh(mesh_uv_wrap(trimesh.creation.icosphere(subdivisions=3)))
    edges = photo_bake._seam_edges(render)
    covered = photo_bake._texel_features(render, torch.ones_like(render.vtx_pos[:, :1]))[..., 0].cpu().numpy() > 0.5
    count, islands = cv2.connectedComponents(covered.astype(np.uint8))
    colours = np.random.default_rng(1).integers(40, 220, size=(count, 3)).astype(np.uint8)
    tex = colours[islands]
    tex[~covered] = 0
    # The gaps between islands are filled before levelling, as the engine does (uv_inpaint).
    tex = cv2.inpaint(tex, (~covered).astype(np.uint8), 3, cv2.INPAINT_TELEA)

    def seam_step(t: np.ndarray) -> float:
        f = t.astype(np.float32)
        mid = lambda s: (edges[:, s, 0] + edges[:, s, 1]) / 2
        inward = lambda s: edges[:, s, 2] - mid(s)
        at = lambda s: mid(s) + inward(s) / np.maximum(np.linalg.norm(inward(s), axis=1, keepdims=True), 1e-9) * 0.75
        a = photo_bake._bilinear(f, at(0)[:, 0], at(0)[:, 1]); b = photo_bake._bilinear(f, at(1)[:, 0], at(1)[:, 1])
        return float(np.linalg.norm(a - b, axis=1).mean())
    before = seam_step(tex)
    after = seam_step(photo_bake.level_seams(render, tex))
    check(len(edges) > 0 and after < 0.2 * before,
          f"texture seams levelled: mean colour step across {len(edges)} seam edges {before:.1f} -> {after:.1f}")

    # Whole bake on a sphere: generated views in a drifted colour, a photo in the true colour.
    render = MeshRender(default_resolution=256, texture_size=256, device=dev)
    render.load_mesh(mesh_uv_wrap(trimesh.creation.icosphere(subdivisions=4)))
    elevs, azims, weights = [0, 0, 0, 0, 90, -90], [0, 90, 180, 270, 0, 180], [1, 0.1, 0.5, 0.1, 0.05, 0.05]
    drift, true = (0.66, 0.30, 0.62), (0.80, 0.30, 0.55)  # purplish where the photo is pink
    views = [Image.new("RGB", (256, 256), tuple(int(c * 255) for c in drift)) for _ in elevs]
    photo = np.zeros((256, 256, 4), np.uint8)
    disc = photo_bake.silhouette(render, 0, 0, 256)
    photo[disc, :3] = [int(c * 255) for c in true]
    photo[disc, 3] = 255
    plain, mask, _ = photo_bake.bake(render, views, elevs, azims, weights, 4, None)
    kept, mask2, info = photo_bake.bake(render, views, elevs, azims, weights, 4, photo)
    target = torch.tensor(true, device=plain.device)
    m = mask[..., 0]
    e_plain = float((plain[m] - target).abs().mean())
    e_kept = float((kept[mask2[..., 0]] - target).abs().mean())
    check(info.get("overlap", 0) > 0.9 and e_kept < 0.5 * e_plain,
          f"bake with the photo: colour error {e_plain:.3f} -> {e_kept:.3f} over the whole texture "
          f"(overlap {info.get('overlap', 0):.2f})")

    # A photo that does not show this model (wrong side, or another creature) must not repaint it.
    # (Stripes where the model is plain: no overall tint or lighting change explains them.)
    other = np.zeros((256, 256, 4), np.uint8)
    stripes = np.array([[40, 200, 60], [30, 40, 220], [240, 230, 40]], np.uint8)[(np.arange(256) // 24) % 3]
    other[..., :3] = stripes[None, :, :]
    other[..., 3] = disc * 255
    kept, _, info = photo_bake.bake(render, views, elevs, azims, weights, 4, other)
    check(info.get("used") == "no" and float((kept - plain).abs().max()) < 1e-6,
          f"a photo that does not match is not used: {info.get('reason', info.get('used'))}")


def test_photo_detail() -> None:
    """The photo's drawing continued over the back (photo_detail.py), on a ball."""
    import numpy as np
    import torch
    import trimesh

    import photo_bake
    import photo_detail
    from hunyuan_engine import add_source_to_path

    add_source_to_path()
    from hy3dgen.texgen.differentiable_renderer.mesh_render import MeshRender
    from hy3dgen.texgen.utils.uv_warp_utils import mesh_uv_wrap

    dev = "cuda" if torch.cuda.is_available() else "cpu"
    render = MeshRender(default_resolution=1024, texture_size=1024, device=dev)
    render.load_mesh(mesh_uv_wrap(trimesh.creation.icosphere(subdivisions=4, radius=1.0)))
    ys, xs = np.mgrid[0:1024, 0:1024]
    lines = np.where((xs % 32 < 6) | (ys % 32 < 6), 0.25, 0.6)  # drawn all over in the photo
    for drawn in (True, False):
        photo = np.repeat((lines if drawn else np.full(lines.shape, 0.6))[..., None], 3, -1).astype(np.float32)
        front, cos, _ = photo_bake.back_project(render, photo, 0, 0)
        share = (cos > 0.5).float()
        texture = front * share + 0.55 * (1 - share)
        before = (texture.cpu().numpy() * 255).astype(np.uint8)
        after = photo_detail.add_detail(render, before, share[..., 0].cpu().numpy(), 0, 0, 0.0)

        def spread(tex, azim):
            im = photo_bake.render_texture(render, torch.tensor(tex, device=dev).float(), 0, azim, 512)
            return float(im[160:352, 160:352].std())

        same = int(np.abs(after.astype(int) - before.astype(int))[share[..., 0].cpu().numpy() > 0.5].max())
        if drawn:
            check(spread(after, 180) > 0.35 * spread(before, 0) and same == 0,
                  f"photo detail: drawing on the back {spread(before, 180):.1f} -> {spread(after, 180):.1f} "
                  f"(front {spread(before, 0):.1f}), the photo's part unchanged")
        else:
            check(spread(after, 180) < 2, f"photo detail: a plain creature stays plain ({spread(after, 180):.1f})")


def test_views() -> None:
    """Side and back pictures painted on (photo_bake.add_views): a red animal whose side and back
    pictures show green and blue markings that the front photo does not show."""
    import numpy as np
    import torch
    import trimesh

    import photo_bake
    from hunyuan_engine import EXTRA_VIEWS, add_source_to_path

    add_source_to_path()
    from hy3dgen.texgen.differentiable_renderer.mesh_render import MeshRender
    from hy3dgen.texgen.utils.uv_warp_utils import mesh_uv_wrap

    dev = "cuda" if torch.cuda.is_available() else "cpu"
    # As the shape model saves it: y up, facing +z.
    parts = [trimesh.creation.box(extents=[0.5, 0.5, 1.2]), trimesh.creation.icosphere(subdivisions=3, radius=0.28)]
    parts[1].apply_translation([0, 0.35, 0.7])
    for x in (-0.2, 0.2):
        for z in (-0.45, 0.45):
            leg = trimesh.creation.box(extents=[0.14, 0.5, 0.14])
            leg.apply_translation([x, -0.45, z])
            parts.append(leg)
    render = MeshRender(default_resolution=512, texture_size=512, device=dev)
    render.load_mesh(mesh_uv_wrap(trimesh.util.concatenate(parts)))
    red = torch.tensor([0.7, 0.2, 0.2], device=dev).expand(512, 512, 3).contiguous()

    def picture(azimuth, stripe):
        rgba = np.zeros((512, 512, 4), np.uint8)
        rgba[photo_bake.silhouette(render, 0, azimuth, 512)] = [178, 51, 51, 255]
        on = rgba[..., 3] > 0
        ys, _ = np.nonzero(on)
        y = (np.arange(512)[:, None] - ys.min()) / np.ptp(ys)
        rgba[on & (y > 0.4) & (y < 0.55), :3] = stripe
        return rgba

    def colour(texture, azimuth):
        im = photo_bake.render_texture(render, texture, 0, azimuth, 256)
        ys, xs = np.nonzero(photo_bake.silhouette(render, 0, azimuth, 256))
        y, x = ys.min() + 0.47 * np.ptp(ys), (xs.min() + xs.max()) / 2
        return im[int(y) - 3:int(y) + 4, int(x) - 10:int(x) + 11].mean((0, 1))

    pictures = {"left": (EXTRA_VIEWS["left"], picture(90, [30, 200, 40])), "back": (EXTRA_VIEWS["back"], picture(180, [30, 60, 220]))}
    share = photo_bake.back_project(render, np.ones((512, 512, 1), np.float32), 0, 0)[0].clamp(0, 1)
    mask = torch.ones_like(red[..., :1]) > 0
    texture, mask, share2, used = photo_bake.add_views(render, red, mask, share, pictures, (0.0, 0.0, 0.0))
    left, back, right, front = (colour(texture, a) for a in (90, 180, -90, 0))
    check(all(u["used"] for u in used) and abs(used[0]["azimuth"] - 90) <= 5 and abs(abs(used[1]["azimuth"]) - 180) <= 5,
          f"side and back pictures lined up: {[(u['name'], u['azimuth'], u['overlap']) for u in used]}")
    check(left[1] > 0.5 > left[0] and back[2] > 0.6 > back[0] and np.abs(front - [0.7, 0.2, 0.2]).max() < 0.03
          and np.abs(right - [0.7, 0.2, 0.2]).max() < 0.03,
          f"each picture painted on its own side only (left {left.round(2)}, back {back.round(2)}, right {right.round(2)}, front {front.round(2)})")
    check(bool((share2 >= share - 1e-5).all()) and float(share2.mean()) > float(share.mean()) + 0.05, "they count as photo for the steps after it")
    # A picture of something else is not painted on.
    wrong = np.zeros((512, 512, 4), np.uint8)
    wrong[240:260, 40:470] = [30, 200, 40, 255]
    same, _, _, used = photo_bake.add_views(render, red, mask, share, {"back": (180.0, wrong)}, (0.0, 0.0, 0.0))
    check(not used[0]["used"] and torch.equal(same, red), f"a picture that does not fit is left out (overlap {used[0]['overlap']})")


def test_double_legs() -> None:
    """A front and a back picture of a two-legged creature: the second pair of legs is found and left out
    of the side drawing (double_legs.py); its tail, and a real four-legged creature, are not touched."""
    import numpy as np
    import trimesh
    from PIL import Image

    import double_legs

    def creature(legs, tail=True):
        body = trimesh.creation.icosphere(subdivisions=4, radius=1.0)
        body.apply_scale([0.35, 0.5, 0.6])
        parts = [body]
        for z in legs:
            for x in (-0.2, 0.2):
                leg = trimesh.creation.cylinder(radius=0.08, height=0.45, sections=24)
                leg.apply_transform(trimesh.transformations.rotation_matrix(np.pi / 2, [1, 0, 0]))
                leg = leg.subdivide().subdivide().subdivide()
                leg.apply_translation([x, -0.48, z])
                parts.append(leg)
        if tail:
            t = trimesh.creation.icosphere(subdivisions=3, radius=0.15)
            t.apply_translation([0, -0.55, -0.55])
            parts.append(t)
        return trimesh.util.concatenate(parts)

    two, four = creature([0.3]), creature([0.3, -0.25])
    step = creature([-0.25])  # four legs, the front ones mid-step: they do not pair up
    for x, z in ((-0.2, 0.45), (0.2, 0.1)):
        leg = creature([0.0], tail=False).split()[1]
        leg.apply_translation([x - leg.centroid[0], 0, z - leg.centroid[2]])
        step = trimesh.util.concatenate([step, leg])
    check(len(double_legs.leg_pairs(two)) == 1 and len(double_legs.leg_pairs(four)) == 2, "pairs of legs counted (the tail is none)")
    pair = double_legs.doubled_pair(four, two)
    check(pair is not None and pair.depth < 0.5 and double_legs.doubled_pair(four, four) is None
          and double_legs.doubled_pair(two, two) is None and double_legs.doubled_pair(four, step) is None, "a second pair is only wrong when the front photo alone does not give it")
    if pair is None:
        return
    got, before, want = (np.asarray(double_legs.side_without(m, p, [90, 100, 110]))[..., 3] > 0
                         for m, p in ((four, pair), (four, pair._replace(feet=())), (two, pair._replace(feet=()))))
    low = slice(int(1024 * 0.82), None)
    check((got[low] ^ want[low]).sum() < 0.1 * (before[low] ^ want[low]).sum(),
          "the side drawing has one pair of legs, and the tail")
    # A side picture settles it: what it shows is what the creature has.
    drawn = {n: double_legs.side_without(m, double_legs.leg_pairs(m)[0]._replace(feet=()), [90, 100, 110]) for n, m in (("two", two), ("four", four))}
    mirrored = {n: im.transpose(Image.Transpose.FLIP_LEFT_RIGHT) for n, im in drawn.items()}
    found = double_legs.unseen_pair(four, {"left": drawn["two"]}), double_legs.unseen_pair(four, {"right": mirrored["two"]})
    check(all(p is not None and p.depth < 0.5 for p in found), "a pair that the side picture does not show is found, from either side")
    check(double_legs.unseen_pair(four, {"left": drawn["four"]}) is None and double_legs.unseen_pair(four, {"right": mirrored["four"]}) is None
          and double_legs.unseen_pair(two, {"left": drawn["two"]}) is None and double_legs.unseen_pair(four, {}) is None,
          "legs that the side picture shows stay")


def test_photo_prep() -> None:
    """Photo preparation (photo_prep.py) without downloads: tidy-up, plain-background key, checks,
    and the upscaler's network."""
    import numpy as np
    import torch
    import photo_prep as pp

    # Stray objects: a small blob away from the subject goes, a separate part of fair size stays.
    a = np.zeros((200, 200), np.uint8)
    a[40:160, 40:140] = 255          # subject
    a[60:100, 160:190] = 255         # separate part, 10 % of the subject: kept (a tail flame)
    a[5:12, 5:12] = 255              # speck: removed
    out, removed = pp.keep_subject(a)
    check(removed == 1 and out[8, 8] == 0 and out[80, 175] == 255 and out[100, 90] == 255,
          f"stray objects removed, subject and its separate parts kept ({removed} removed)")

    # Plain background: a soft orange "flame" fading into white is kept (rembg drops such parts),
    # a white patch enclosed by the subject's outline is kept, the white around it is not.
    rgb = np.full((240, 240, 3), 252, np.uint8)
    rgb[60:200, 50:170] = (40, 30, 30)            # outline
    rgb[66:194, 56:164] = (200, 50, 40)           # body
    rgb[110:150, 90:130] = (252, 252, 252)        # white belly patch inside the outline
    for i in range(40):                           # flame: orange fading to white over 40 px
        t = i / 40
        rgb[20:60, 180 + i // 2:182 + i // 2] = (np.array([250, 150, 40]) * (1 - t) + 252 * t).astype(np.uint8)
    colour = pp.plain_background(rgb)
    check(colour is not None and colour[0] > 95, "a plain background is recognised")
    k = pp.key_out(rgb, colour)
    check(k[5, 5] < 10 and k[130, 110] > 240 and k[100, 100] > 240 and k[40, 181] > 200,
          f"plain background keyed out; enclosed white and the soft flame kept ({k[40, 181]})")
    # rembg's cut stays the base: a white crest touching the white background (which the key alone
    # would cut) stays, the flame rembg dropped is added, a grey ground shadow is not.
    rgb[200:215, 40:200] = (170, 170, 172)        # shadow under the body
    rem = np.zeros(rgb.shape[:2], np.uint8)
    rem[60:200, 50:170] = 255
    rem[30:60, 60:100] = 255                      # rembg's white crest, same white as the background
    rgb[30:60, 60:100] = (250, 250, 251)
    out = pp.add_keyed_parts(rgb, rem, pp.plain_background(rgb))
    check(out[45, 80] == 255 and out[40, 181] > 200 and out[207, 120] < 30 and out[5, 5] < 10,
          f"plain background: rembg's white crest kept, dropped flame added ({out[40, 181]}), shadow not ({out[207, 120]})")
    noisy = np.random.default_rng(1).integers(0, 255, (100, 100, 3), dtype=np.uint8)
    check(pp.plain_background(noisy) is None, "a busy background is left to rembg")

    # Checks.
    edge = np.zeros((200, 200), np.uint8)
    edge[50:150, 0:100] = 255
    notes = pp.edge_notes(edge, False)
    check(len(notes) == 1 and "left" in notes[0]["text"], "a subject cut off at the edge is reported")
    check(pp.edge_notes(a, False) == [], "a subject inside the picture is not reported")
    img = np.zeros((256, 256, 3), np.uint8)
    img[::8] = 255
    img[:, ::8] = 255
    sharp_alpha = np.full((256, 256), 255, np.uint8)
    import cv2

    check(pp.blur_note(img, sharp_alpha) == [], "a sharp picture is not called blurry")
    check(len(pp.blur_note(cv2.GaussianBlur(img, (0, 0), 6), sharp_alpha)) == 1, "a blurry picture is reported")

    # Upscaler network: the parameter names and count of the released Real-ESRGAN weights, x4 out.
    net = pp._rrdb_net()
    names = list(net.state_dict().keys())
    check(len(names) == 192 and names[0] == "conv_first.weight" and names[-1] == "conv_last.bias",
          f"Real-ESRGAN network matches the released weights' layout ({len(names)} tensors)")
    with torch.no_grad():
        y = net(torch.zeros(1, 3, 12, 16))
    check(tuple(y.shape) == (1, 3, 48, 64), "upscaler makes pictures 4 times bigger")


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
    # A small picture with a stray object: upscaled (downloads Real-ESRGAN, 18 MB, once), tidied.
    small = os.path.join(tmp, "small.png")
    img = Image.open(photo).resize((128, 128), Image.LANCZOS)
    px = img.load()
    for y in range(4, 10):
        for x in range(4, 10):
            px[x, y] = (30, 30, 200)
    img.save(small)
    res = Engine().cutout(small, out, source_out=os.path.join(tmp, "source.png"))
    texts = " ".join(n["text"] for n in res["notes"])
    w = Image.open(out).size[0]
    check("4 times bigger" in texts and w > 300 and "stray" in texts and os.path.exists(os.path.join(tmp, "source.png")),
          f"small picture upscaled to {w} px and stray object removed: {texts[:120]}")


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
        guarded(test_photo_bake)
        guarded(test_photo_detail)
        guarded(test_views)
        guarded(test_double_legs)
        guarded(test_photo_prep)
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
