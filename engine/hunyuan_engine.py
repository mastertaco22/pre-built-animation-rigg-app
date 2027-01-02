"""
Photo -> textured low-poly 3D model with Tencent Hunyuan3D 2.0, for Creature Auto Rigger.

This wraps Tencent's own code (downloaded at install time, see HY3D_SRC); nothing here
re-implements the models. The steps are the ones of Hunyuan3D-2's gradio_app.py:

  1. background removal (rembg)              - hy3dgen.rembg.BackgroundRemover
  2. shape: Hunyuan3D-DiT-v2-mini-Turbo      - Hunyuan3DDiTFlowMatchingPipeline (+ FlashVDM on GPU);
     with side or back pictures Hunyuan3D-DiT-v2-mv-Turbo instead, which takes several views
  3. clean-up + low poly: floaters, degenerate faces, quadric reduction to the target face count
  4. texture: Hunyuan3D-Paint-v2-0-Turbo     - Hunyuan3DPaintPipeline (UV unwrap, delight, 6 views), then
     photo_bake.bake: the six views plus the photo itself, colour-matched (see photo_bake.py), then
     the hidden side mirrored, colours cleaned, the photo's fine drawing continued where the photo
     does not reach (photo_detail.py) and the texture's seams levelled

Low graphics memory (the target is an 8 GB laptop GPU): the shape model is moved back to
system memory before texturing, and the texture models use diffusers' model CPU offload,
so only the part that is running sits on the GPU.

Tencent Hunyuan 3D 2.0 is licensed under the Tencent Hunyuan 3D 2.0 Community License,
which does not apply in the European Union, the United Kingdom and South Korea.
"""
from __future__ import annotations

import gc
import json
import os
import sys
import time
from typing import Any, Callable, Dict, List, Optional

Progress = Callable[[str, Dict[str, Any]], None]

HERE = os.path.dirname(os.path.abspath(__file__))
VERSIONS = json.load(open(os.path.join(HERE, "versions.json"), encoding="utf-8"))

SHAPE_REPO = VERSIONS["models"]["shape"]["repo"]
SHAPE_SUB = VERSIONS["models"]["shape"]["subfolder"]
SHAPE_VAE_SUB = "hunyuan3d-vae-v2-mini-turbo"
TEX_REPO = VERSIONS["models"]["texture"]["repo"]
TEX_SUBS: List[str] = VERSIONS["models"]["texture"]["subfolders"]
PAINT_SUB = TEX_SUBS[1]
# The shape model for more than one picture (front, sides, back). Downloaded only when it is wanted.
VIEWS_REPO = VERSIONS["models"]["shapeViews"]["repo"]
VIEWS_SUB = VERSIONS["models"]["shapeViews"]["subfolder"]
VIEWS_VAE_REPO = VERSIONS["models"]["shapeViews"]["vaeRepo"]
VIEWS_VAE_SUB = VERSIONS["models"]["shapeViews"]["vaeSubfolder"]

# Only the files the pipelines read (the repos also hold the same weights in other formats).
DOWNLOADS = [
    (SHAPE_REPO, [f"{SHAPE_SUB}/config.yaml", f"{SHAPE_SUB}/model.fp16.safetensors",
                  f"{SHAPE_VAE_SUB}/config.yaml", f"{SHAPE_VAE_SUB}/model.fp16.safetensors"], []),
    # Tencent's paint UNet loader reads unet/diffusion_pytorch_model.bin. The .safetensors next to it
    # holds different weights (checked tensor by tensor), so it is the one left out.
    (TEX_REPO, [f"{TEX_SUBS[0]}/*", f"{PAINT_SUB}/*"], [f"{PAINT_SUB}/unet/diffusion_pytorch_model.safetensors"]),
]
VIEWS_DOWNLOADS = [
    (VIEWS_REPO, [f"{VIEWS_SUB}/config.yaml", f"{VIEWS_SUB}/model.fp16.safetensors"], []),
    (VIEWS_VAE_REPO, [f"{VIEWS_VAE_SUB}/config.yaml", f"{VIEWS_VAE_SUB}/model.fp16.safetensors"], []),
]
PAINT_UNET_FILE = "diffusion_pytorch_model.bin"

# The extra pictures, by the camera's azimuth around the creature (0 = its front, photo_bake.py's
# convention). "left" shows the creature's own left side: its nose points left in the picture.
EXTRA_VIEWS = {"left": 90.0, "back": 180.0, "right": -90.0}
OTHER_SIDE = {"left": "right", "right": "left"}
# Sampling steps. With several pictures, 5 (enough for one photo) leave the surface lumpy.
SHAPE_STEPS, VIEWS_STEPS = 5, 10

# Below this much graphics memory the texture models are offloaded to system memory.
OFFLOAD_BELOW_GB = 14.0
MIN_GPU_GB = 5.5


def missing_side(views) -> Optional[str]:
    """The side without a picture when exactly one side has one."""
    missing = [side for side in OTHER_SIDE if side not in views]
    return missing[0] if len(missing) == 1 else None


class EngineError(Exception):
    """An error with a code the app turns into advice."""

    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


def models_dir() -> str:
    d = os.environ.get("HY3DGEN_MODELS")
    if not d:
        raise EngineError("setup", "HY3DGEN_MODELS is not set.")
    return d


def add_source_to_path() -> None:
    src = os.environ.get("HY3D_SRC")
    if src and src not in sys.path:
        sys.path.insert(0, src)


def gpu_info() -> Dict[str, Any]:
    import torch

    if not torch.cuda.is_available():
        return {"cuda": False, "gpu": None, "vramGB": 0.0}
    p = torch.cuda.get_device_properties(0)
    return {"cuda": True, "gpu": p.name, "vramGB": round(p.total_memory / 1024**3, 1), "capability": f"{p.major}.{p.minor}"}


def models_present() -> bool:
    base = os.environ.get("HY3DGEN_MODELS")
    if not base:
        return False
    need = [
        os.path.join(base, SHAPE_REPO, SHAPE_SUB, "model.fp16.safetensors"),
        os.path.join(base, SHAPE_REPO, SHAPE_VAE_SUB, "model.fp16.safetensors"),
        os.path.join(base, TEX_REPO, TEX_SUBS[0], "unet", "diffusion_pytorch_model.safetensors"),
        os.path.join(base, TEX_REPO, PAINT_SUB, "unet", PAINT_UNET_FILE),
    ]
    return all(os.path.isfile(p) for p in need)


def views_present() -> bool:
    """The multi-picture shape model is downloaded."""
    base = os.environ.get("HY3DGEN_MODELS")
    return bool(base) and all(os.path.isfile(os.path.join(base, repo, sub, "model.fp16.safetensors"))
                              for repo, sub in ((VIEWS_REPO, VIEWS_SUB), (VIEWS_VAE_REPO, VIEWS_VAE_SUB)))


def download_size_mb(downloads=None) -> Optional[int]:
    """Total size of the files download_models fetches, from the Hugging Face API (None if offline)."""
    import fnmatch

    from huggingface_hub import HfApi

    try:
        total = 0
        for repo, allow, ignore in downloads or DOWNLOADS:
            info = HfApi().model_info(repo, files_metadata=True)
            for f in info.siblings:
                name = f.rfilename
                if any(fnmatch.fnmatch(name, a) for a in allow) and not any(fnmatch.fnmatch(name, i) for i in ignore):
                    total += f.size or 0
        return total // (1024 * 1024)
    except Exception:  # noqa: BLE001 - the progress bar just shows no total
        return None


def download_models(progress: Progress, downloads=None) -> None:
    """Downloads the model files into HY3DGEN_MODELS/<repo>/<subfolder> (about 17.5 GB, once; the
    multi-picture shape model, VIEWS_DOWNLOADS, about 5 GB)."""
    from huggingface_hub import snapshot_download

    base = models_dir()
    for repo, allow, ignore in downloads or DOWNLOADS:
        progress("download", {"message": f"Downloading {repo}…"})
        # Large files over home internet: retry, resuming the partial files (huggingface_hub does that).
        for attempt in range(1, 6):
            try:
                snapshot_download(repo_id=repo, allow_patterns=allow, ignore_patterns=ignore or None,
                                  local_dir=os.path.join(base, repo))
                break
            except Exception as e:  # noqa: BLE001 - becomes advice
                import traceback

                traceback.print_exc()
                name = type(e).__name__
                network = any(k in name for k in ("Connection", "Offline", "LocalEntryNotFound", "Timeout", "ChunkedEncoding", "Protocol"))
                if not network:
                    raise EngineError("download", f"Downloading {repo} failed: {name}: {e}") from e
                if attempt == 5:
                    raise EngineError("offline", "Could not reach Hugging Face to download the models "
                                                 f"({name}). Check the internet connection and press Download again: "
                                                 "it continues where it stopped.") from e
                progress("download", {"message": f"Connection problem ({name}); retrying ({attempt}/4)…"})
                time.sleep(5 * attempt)


# Pieces that hang in the air (the tip of a leaf whose thin stem got lost): at most this share of the
# surface, and at least this far from the rest (share of the model's size).
FLOATING_AREA = 0.01
FLOATING_GAP = 0.004


def drop_floating(mesh):
    """Removes small pieces that touch nothing. Separate parts that lie against the body (eyes, armour)
    stay, whatever their size."""
    import numpy as np
    from scipy.sparse import coo_matrix
    from scipy.sparse.csgraph import connected_components
    from scipy.spatial import cKDTree
    from trimesh.grouping import unique_rows

    if len(mesh.faces) == 0:
        return mesh
    _, point = unique_rows(mesh.vertices)  # vertices split at seams count as one
    corners = np.asarray(point).reshape(-1)[mesh.faces]
    a, b = corners[:, [0, 1]].reshape(-1), corners[:, [1, 2]].reshape(-1)
    n = int(corners.max()) + 1
    _, label = connected_components(coo_matrix((np.ones(len(a), np.int8), (a, b)), shape=(n, n)), directed=False)
    part = label[corners[:, 0]]
    area = np.bincount(part, weights=mesh.area_faces)
    size = float(np.linalg.norm(mesh.extents))
    centers = mesh.triangles.reshape(-1, 3), np.repeat(part, 3)
    small = [p for p in np.flatnonzero(area) if area[p] <= FLOATING_AREA * area.sum()]
    keep = np.ones(len(mesh.faces), bool)
    # From the largest: a bead that touches a kept piece stays with it.
    rest = ~np.isin(centers[1], small)
    for p in sorted(small, key=lambda q: -area[q]):
        mine = centers[1] == p
        gap = float(cKDTree(centers[0][rest]).query(centers[0][mine])[0].min()) if rest.any() else 0.0
        if gap > FLOATING_GAP * size:
            gap = _surface_gap(mesh, keep & (part != p) & ~np.isin(part, [q for q in small if area[q] < area[p]]), centers[0][mine])
        if gap > FLOATING_GAP * size:
            keep[part == p] = False
        else:
            rest |= mine
    if keep.all():
        return mesh
    print(f"[shape] {len(set(part[~keep]))} loose piece(s) removed, {area[np.unique(part[~keep])].sum() / area.sum():.1%} of the surface",
          file=sys.stderr, flush=True)
    mesh.update_faces(keep)
    mesh.remove_unreferenced_vertices()
    return mesh


def _surface_gap(mesh, faces, points) -> float:
    """Shortest distance from `points` to the given faces (corner distances overlook large triangles)."""
    import numpy as np
    from trimesh.triangles import closest_point

    tris = mesh.triangles[faces]
    if len(tris) == 0:
        return 0.0
    best = np.inf
    for q in points[:: max(1, len(points) // 60)]:
        best = min(best, float(np.linalg.norm(closest_point(tris, np.repeat(q[None], len(tris), 0)) - q, axis=1).min()))
    return best


def not_metal(mesh) -> None:
    """Writes "not metal" into the material. Left out, glTF means solid metal, and a dark creature looks
    almost black in the app and in game engines."""
    material = getattr(mesh.visual, "material", None)
    if material is None:
        return
    if hasattr(material, "to_pbr"):
        material = mesh.visual.material = material.to_pbr()
    material.metallicFactor = 0.0
    material.roughnessFactor = 0.9
    if material.baseColorTexture is not None:
        material.baseColorFactor = [255, 255, 255, 255]  # the texture's own colours, not tinted


def smooth_normals(mesh):
    """Area-weighted smooth vertex normals, shared by vertices at the same position (UV seams split
    vertices; without sharing, every seam would show as a crease). Hunyuan3D's output has no normals,
    so viewers would shade it flat."""
    import numpy as np

    v = np.asarray(mesh.vertices)
    f = np.asarray(mesh.faces)
    _, group = np.unique(np.round(v, 6), axis=0, return_inverse=True)
    group = group.reshape(-1)
    weighted = np.asarray(mesh.face_normals) * np.asarray(mesh.area_faces)[:, None]
    acc = np.zeros((group.max() + 1, 3))
    for k in range(3):
        np.add.at(acc, group[f[:, k]], weighted)
    n = acc[group]
    n /= np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-12)
    mesh.vertex_normals = n
    return mesh


# Where load_paint_unet puts the six-view UNet (set by the code that builds the six-view model).
PAINT_UNET_DEVICE = "cpu"


def load_paint_unet(unet_dir: str, dtype, device: str = "cpu"):
    """Tencent's UNet2p5DConditionModel.from_pretrained, with less memory: the model is built without
    memory (meta tensors), the 7.3 GB fp32 checkpoint is memory-mapped instead of read whole, and each
    tensor is converted to the pipeline's dtype on the way in. The result is the same as theirs
    (load fp32, then .to(dtype)); the peak memory is about half, which matters on a 16 GB PC."""
    import torch
    from diffusers import UNet2DConditionModel
    from hy3dgen.texgen.hunyuanpaint.unet.modules import UNet2p5DConditionModel

    with open(os.path.join(unet_dir, "config.json"), encoding="utf-8") as fh:
        config = json.load(fh)
    with torch.device("meta"):
        unet = UNet2p5DConditionModel(UNet2DConditionModel(**config))
    state = torch.load(os.path.join(unet_dir, PAINT_UNET_FILE), map_location="cpu", weights_only=True, mmap=True)
    # Straight to the target device one tensor at a time: on the GPU path almost nothing stays in RAM.
    state = {k: v.to(device=device, dtype=dtype) for k, v in state.items()}
    unet.load_state_dict(state, strict=True, assign=True)
    left = [n for n, t in list(unet.named_parameters()) + list(unet.named_buffers()) if t.is_meta]
    if left:
        raise EngineError("internal", f"Paint UNet: {len(left)} tensors were not loaded (e.g. {left[0]}).")
    return unet


def use_low_memory_unet_loader() -> None:
    """Makes Hunyuan3D's multiview model get its UNet from load_paint_unet instead of the original
    loader. Tencent's files are not changed."""
    import torch
    from hy3dgen.texgen.utils import multiview_utils

    real = multiview_utils.DiffusionPipeline
    if getattr(real, "_car_low_memory", False):
        return

    class LowMemoryDiffusionPipeline:
        _car_low_memory = True

        @staticmethod
        def from_pretrained(path, **kwargs):
            if "unet" in kwargs:
                return real.from_pretrained(path, **kwargs)
            unet = load_paint_unet(os.path.join(path, "unet"), kwargs.get("torch_dtype", torch.float32), PAINT_UNET_DEVICE)
            # unet=None makes diffusers skip that component (its type check cannot handle this custom
            # class); the pipeline's constructor only registers it, so it is registered afterwards.
            pipe = real.from_pretrained(path, unet=None, **kwargs)
            pipe.register_modules(unet=unet)
            return pipe

    multiview_utils.DiffusionPipeline = LowMemoryDiffusionPipeline


def memory_text() -> str:
    """One line for the log: system memory and GPU memory in use."""
    import psutil
    import torch

    vm = psutil.virtual_memory()
    rss = psutil.Process().memory_info().rss
    line = f"RAM free {vm.available / 1024**3:.1f} of {vm.total / 1024**3:.1f} GB, engine uses {rss / 1024**3:.1f} GB"
    if torch.cuda.is_available():
        line += f"; GPU in use {torch.cuda.memory_allocated() / 1024**3:.1f} GB"
    return line


# Free RAM needed before each model loads. Measured on a 16 GB laptop with the low-memory loaders:
# the shape model adds about 0.4 GB of RAM, the light-removal model 0.3 GB, the six-view model
# (read in place from its file, straight onto the GPU) under 1 GB; these leave a margin for peaks.
SHAPE_RAM_GB = 1.5
DELIGHT_RAM_GB = 1.5
SIX_VIEW_RAM_GB = 2.0


def need_memory(gb: float, what: str) -> None:
    """Stops with advice instead of letting Windows run out of memory (which can freeze the PC)."""
    import psutil

    free = psutil.virtual_memory().available / 1024**3
    print(f"[memory] before {what}: {memory_text()}", file=sys.stderr, flush=True)
    if free < gb:
        raise EngineError("ram", f"Not enough free memory for {what}: {free:.1f} GB free, about {gb:.1f} GB needed. "
                                 "Close other programs (browsers, Discord, Steam, games) and try again.")


def load_module_low_memory(build, ckpt_path: str, prefix: str, strict: bool, dtype, device):
    """Builds a module and loads its weights like Tencent's loaders (build in fp32, load_state_dict,
    then .to(device, dtype)) but without their memory peak: the weights are not allocated while
    building (accelerate's init_empty_weights; small buffers are created normally), each tensor is
    read from the .safetensors file on its own and converted to dtype, then the module moves to
    the device. The values are the same as theirs."""
    import torch
    from accelerate import init_empty_weights
    from safetensors import safe_open

    with init_empty_weights(include_buffers=False):
        module = build()
    state = {}
    with safe_open(ckpt_path, framework="pt", device="cpu") as f:
        for key in f.keys():
            if key.startswith(prefix):
                state[key[len(prefix):]] = f.get_tensor(key).to(dtype)
    module.load_state_dict(state, strict=strict, assign=True)
    del state
    # With strict=False Tencent's loader leaves the weights the file does not have at their random
    # start values. Here they are the ShapeVAE encoder's, which generation never runs; zeros.
    for name, param in list(module.named_parameters()):
        if param.is_meta:
            owner = module.get_submodule(name.rsplit(".", 1)[0]) if "." in name else module
            setattr(owner, name.rsplit(".", 1)[-1], torch.nn.Parameter(torch.zeros(param.shape, dtype=dtype), requires_grad=param.requires_grad))
    return module.to(device=device, dtype=dtype)


def load_shape_pipeline(device: str, dtype, repo: str = SHAPE_REPO, subfolder: str = SHAPE_SUB):
    """Hunyuan3DDiTFlowMatchingPipeline.from_single_file with load_module_low_memory. Tencent's loader
    reads the whole 3.8 GB checkpoint and builds every model in fp32 first (about 11 GB of RAM);
    this one needs about one model part at a time."""
    import yaml
    from hy3dgen.shapegen import Hunyuan3DDiTFlowMatchingPipeline
    from hy3dgen.shapegen.pipelines import instantiate_from_config

    folder = os.path.join(models_dir(), repo, subfolder)
    ckpt = os.path.join(folder, "model.fp16.safetensors")
    with open(os.path.join(folder, "config.yaml"), encoding="utf-8") as fh:
        config = yaml.safe_load(fh)
    parts = {}
    for name, strict in (("model", True), ("vae", False), ("conditioner", True)):
        parts[name] = load_module_low_memory(lambda n=name: instantiate_from_config(config[n]), ckpt, name + ".",
                                             strict, dtype, device)
        gc.collect()
    return Hunyuan3DDiTFlowMatchingPipeline(
        vae=parts["vae"], model=parts["model"], conditioner=parts["conditioner"],
        scheduler=instantiate_from_config(config["scheduler"]),
        image_processor=instantiate_from_config(config["image_processor"]),
        device=device, dtype=dtype,
        from_pretrained_kwargs=dict(model_path=repo, subfolder=subfolder, use_safetensors=True,
                                    variant="fp16", dtype=dtype, device=device))


def use_low_memory_vae_loader() -> None:
    """FlashVDM loads the turbo ShapeVAE through ShapeVAE.from_single_file; same memory fix."""
    import yaml
    from hy3dgen.shapegen.models import ShapeVAE

    if getattr(ShapeVAE, "_car_low_memory", False):
        return
    original = ShapeVAE.from_single_file.__func__

    def from_single_file(cls, ckpt_path, config_path, device="cuda", dtype=None, use_safetensors=None, **kwargs):
        import torch

        dtype = torch.float16 if dtype is None else dtype
        ckpt_path = ckpt_path.replace(".ckpt", ".safetensors") if use_safetensors else ckpt_path
        if not ckpt_path.endswith(".safetensors"):
            return original(cls, ckpt_path, config_path, device=device, dtype=dtype, use_safetensors=use_safetensors, **kwargs)
        with open(config_path, encoding="utf-8") as fh:
            params = yaml.safe_load(fh)["params"]
        params.update(kwargs)
        return load_module_low_memory(lambda: cls(**params), ckpt_path, "", False, dtype, device)

    ShapeVAE.from_single_file = classmethod(from_single_file)
    ShapeVAE._car_low_memory = True


_PHOTO_PAINT = None


def photo_paint_class():
    """Hunyuan3DPaintPipeline whose last step (baking the six views into the texture) is
    photo_bake.bake: the user's photo is projected onto the front and the generated colours are
    matched to it. Everything before that step is Tencent's __call__ unchanged."""
    global _PHOTO_PAINT
    if _PHOTO_PAINT is not None:
        return _PHOTO_PAINT
    import numpy as np
    import torch
    from hy3dgen.texgen.pipelines import Hunyuan3DPaintPipeline
    from hy3dgen.texgen.utils.uv_warp_utils import mesh_uv_wrap
    from PIL import Image

    import photo_bake
    import photo_detail

    class PhotoPaint(Hunyuan3DPaintPipeline):
        bake_info: Dict[str, Any] = {}
        use_photo = True  # False: Tencent's bake (the "Match texture to photo" option off)
        clean_colors = True  # photo_bake.clean_texture (the "Clean colours" option)
        mirror_hidden = True  # photo_bake.mirror_sides (the "Mirror the photo's side" option)
        extra_photos: Dict[str, Any] = {}  # side and back pictures: name (EXTRA_VIEWS) -> RGBA picture
        sharpen_views = None  # makes the six 512 px views 4x bigger (Engine._sharpen_views); None: as they are

        @torch.no_grad()
        def __call__(self, mesh, image):
            photo = image if isinstance(image, Image.Image) else Image.open(image)
            # The side and back pictures too, so the generated views follow them instead of guessing.
            pictures = [photo] + (list(self.extra_photos.values()) if self.use_photo else [])
            delight = self.models["delight_model"]
            prompts = [self.recenter_image(p) for p in pictures]
            prompts = delight.each(prompts) if isinstance(delight, OnDemandModel) else [delight(p) for p in prompts]
            mesh = mesh_uv_wrap(mesh)
            self.render.load_mesh(mesh)
            cfg = self.config
            elevs, azims, weights = cfg.candidate_camera_elevs, cfg.candidate_camera_azims, cfg.candidate_view_weights
            normal_maps = self.render_normal_multiview(elevs, azims, use_abs_coor=True)
            position_maps = self.render_position_multiview(elevs, azims)
            camera_info = [(((azim // 30) + 9) % 12) // {-20: 1, 0: 1, 20: 1, -90: 3, 90: 3}[elev]
                           + {-20: 0, 0: 12, 20: 24, -90: 36, 90: 40}[elev] for azim, elev in zip(azims, elevs)]
            try:
                views = self.models["multiview_model"](prompts, normal_maps + position_maps, camera_info)
            except torch.cuda.OutOfMemoryError:
                if len(prompts) == 1:
                    raise
                views = None  # retried below, where the failed run's tensors are no longer held
            if views is None:
                print("[texture] not enough graphics memory for all pictures: views made from the front photo", file=sys.stderr, flush=True)
                gc.collect()
                torch.cuda.empty_cache()
                views = self.models["multiview_model"](prompts[:1], normal_maps + position_maps, camera_info)
            if self.sharpen_views is not None:
                views = self.sharpen_views(views)
            views = [v.resize((cfg.render_size, cfg.render_size)) for v in views]
            rgba = np.asarray(photo.convert("RGBA")) if self.use_photo and photo.mode in ("RGBA", "LA", "P") else None
            texture, mask, self.bake_info = photo_bake.bake(
                self.render, views, elevs, azims, weights, cfg.bake_exp, rgba,
                log=lambda m: print(f"[texture] {m}", file=sys.stderr, flush=True))
            # How much of each texel is the photo's; carried through the mirroring as a 4th channel.
            share = self.bake_info.pop(photo_bake.PHOTO_SHARE, None)
            if self.mirror_hidden and self.bake_info.get("used") in ("projected", "colours"):
                t0 = time.time()
                if share is not None:
                    texture = torch.cat([texture, share.to(texture.dtype)], dim=-1)
                texture, mask, mirror_info = photo_bake.mirror_sides(
                    self.render, texture, mask, self.bake_info["elevation"], self.bake_info["azimuth"],
                    log=lambda m: print(f"[texture] {m}", file=sys.stderr, flush=True),
                    lens=self.bake_info.get("perspective", 0.0))
                if share is not None:
                    # A copy, not a view: Tencent's fill-in (C++) reads the memory as if it had 3 channels.
                    texture, share = texture[..., :3].contiguous(), texture[..., 3:].contiguous()
                self.bake_info.update(mirror_info)
                print(f"[texture] mirroring took {time.time() - t0:.1f} s", file=sys.stderr, flush=True)
            if self.extra_photos and self.use_photo:
                t0 = time.time()
                pictures = {n: (EXTRA_VIEWS[n], np.asarray(im.convert("RGBA"))) for n, im in self.extra_photos.items()}
                # Both sides are to be the same, and only one has a picture: the other gets it mirrored, so the
                # finished model follows the picture whichever side comes out cleaner to clone.
                mirrored = missing_side(self.extra_photos) if self.mirror_hidden else None
                if mirrored is not None:
                    pictures[mirrored] = (EXTRA_VIEWS[mirrored], pictures[OTHER_SIDE[mirrored]][1][:, ::-1].copy())
                texture, mask, share, used = photo_bake.add_views(
                    self.render, texture, mask, torch.zeros_like(texture[..., :1]) if share is None else share,
                    pictures,
                    (self.bake_info.get("elevation", 0.0), self.bake_info.get("azimuth", 0.0), self.bake_info.get("perspective", 0.0)),
                    log=lambda m: print(f"[texture] {m}", file=sys.stderr, flush=True))
                self.bake_info["views"] = [v for v in used if v["name"] != mirrored]
                print(f"[texture] side and back pictures took {time.time() - t0:.1f} s", file=sys.stderr, flush=True)
            mask_np = (mask.squeeze(-1).cpu().numpy() * 255).astype(np.uint8)
            # uv_inpaint flips the renderer's mesh in place when it runs on the CPU: put it back after.
            vtx = self.render.vtx_pos.clone(), self.render.vtx_uv.clone()
            filled = np.asarray(self.render.uv_inpaint(texture, mask_np))
            self.render.vtx_pos, self.render.vtx_uv = vtx
            if self.clean_colors:
                t0 = time.time()
                filled = photo_bake.clean_texture(filled, None if share is None else share[..., 0].cpu().numpy())
                print(f"[texture] colours cleaned in {time.time() - t0:.1f} s", file=sys.stderr, flush=True)
            if share is not None and self.bake_info.get("used") == "projected":
                # The parts the photo does not show get its fine drawing too (photo_detail.py).
                t0 = time.time()
                filled = photo_detail.add_detail(
                    self.render, filled, share[..., 0].cpu().numpy(), self.bake_info["elevation"],
                    self.bake_info["azimuth"], self.bake_info.get("perspective", 0.0),
                    log=lambda m: print(f"[texture] {m}", file=sys.stderr, flush=True))
                print(f"[texture] detail added in {time.time() - t0:.1f} s", file=sys.stderr, flush=True)
            # Last: both sides of every seam of the texture get the same colour (no lines on the model).
            t0 = time.time()
            filled = photo_bake.level_seams(self.render, np.ascontiguousarray(filled[..., :3]).astype(np.uint8),
                                            log=lambda m: print(f"[texture] {m}", file=sys.stderr, flush=True))
            print(f"[texture] seams levelled in {time.time() - t0:.1f} s", file=sys.stderr, flush=True)
            self.render.set_texture(torch.tensor(filled / 255).float().to(texture.device))
            return self.render.save_mesh()

    _PHOTO_PAINT = PhotoPaint
    return PhotoPaint


def build_six_view_model(cfg, device: str):
    """Tencent's Multiview_Diffusion_Net with the UNet (3.4 GB) loaded straight onto `device`, never
    through system memory. The text encoder and VAE (about 0.8 GB together) wait in
    system memory and each moves to the GPU only while it runs (accelerate hooks, chained so the
    previous one leaves first). diffusers' enable_model_cpu_offload is not used: it first moves the
    whole pipeline, UNet included, into system memory."""
    import copy

    import torch
    from accelerate import cpu_offload_with_hook
    from hy3dgen.texgen.utils.multiview_utils import Multiview_Diffusion_Net

    global PAINT_UNET_DEVICE
    use_low_memory_unet_loader()
    c = copy.copy(cfg)
    c.device = device  # Tencent's code ends with pipeline.to(device); the UNet is already there
    PAINT_UNET_DEVICE = device
    try:
        net = Multiview_Diffusion_Net(c)
    finally:
        PAINT_UNET_DEVICE = "cpu"
    pipe = net.pipeline
    hook = None
    for name in ("text_encoder", "image_encoder", "vae"):
        part = getattr(pipe, name, None)
        if isinstance(part, torch.nn.Module):
            _, hook = cpu_offload_with_hook(part, device, prev_module_hook=hook)  # moves it to RAM now
    # With some parts in RAM, diffusers would guess the pipeline's device from whichever part it looks
    # at first; everything runs on `device`, as in Tencent's normal path.
    run_on = torch.device(device)
    pipe.__class__ = type(pipe.__class__.__name__, (pipe.__class__,), {
        "device": property(lambda self: run_on), "_execution_device": property(lambda self: run_on)})
    gc.collect()
    return net


class OnDemandModel:
    """Low-memory texturing: a texture model that is loaded when its step starts and freed when the
    step ends, so the light-removal model and the six-view model are never in memory together."""

    def __init__(self, label: str, gb: float, build, progress: Progress):
        self.label, self.gb, self.build, self.progress = label, gb, build, progress

    def each(self, items) -> list:
        """The model's result for each item, loaded once."""
        return self._run(lambda model: [model(item) for item in items])

    def __call__(self, *args, **kwargs):
        return self._run(lambda model: model(*args, **kwargs))

    def _run(self, work):
        import torch

        need_memory(self.gb, self.label)
        self.progress("load", {"message": f"Loading the {self.label}…"})
        model = self.build()
        print(f"[memory] {self.label} loaded: {memory_text()}", file=sys.stderr, flush=True)
        self.progress("texture", {"message": "Painting the texture (this is the slow part)…"})
        try:
            return work(model)
        finally:
            del model
            gc.collect()
            torch.cuda.empty_cache()


class Engine:
    def __init__(self) -> None:
        add_source_to_path()
        self.shape = None
        self.shape_views = False  # the loaded shape model is the one for several pictures
        self.paint = None
        self.paint_size = None
        self.rembg = None
        self.device = None

    # ----------------------------------------------------------------- info
    def info(self) -> Dict[str, Any]:
        import torch

        g = gpu_info()
        usable = g["cuda"] and g["vramGB"] >= MIN_GPU_GB
        if usable:
            reason = f"{g['gpu']} ({g['vramGB']:.0f} GB)"
            if g["vramGB"] < OFFLOAD_BELOW_GB:
                reason += " - low-memory mode: parts of the models wait in system memory, so texturing is slower."
        elif g["cuda"]:
            reason = f"{g['gpu']} has {g['vramGB']:.1f} GB; Hunyuan3D needs at least 6 GB of graphics memory."
        else:
            reason = "No NVIDIA graphics card with CUDA was found. Hunyuan3D needs one for textures."
        return {**g, "torch": torch.__version__, "torchCuda": torch.version.cuda, "usable": usable,
                "deviceReason": reason, "modelsPresent": models_present(), "viewsPresent": views_present()}

    # ----------------------------------------------------------- cut-out
    def cutout(self, image_path: str, out_path: str, keep_background: bool = False, upscale: bool = True,
               tidy: bool = True, source_out: Optional[str] = None) -> Dict[str, Any]:
        """Prepares the photo (photo_prep.py): background removal, stray objects removed, small
        photos made 4x bigger, checks. Writes the cut-out (RGBA) and, with `source_out`, the same
        picture without the cut (RGB), for the touch-up brush's restore."""
        import numpy as np
        from PIL import Image

        import photo_prep

        notes: List[Dict[str, str]] = []
        image = Image.open(image_path).convert("RGBA")
        if keep_background and image.getextrema()[3][0] == 255:
            raise EngineError("no-alpha", "This picture has no transparent background. Turn background removal back on.")
        if keep_background:
            rgba = np.array(image)
            rgb = rgba[..., :3].copy()
        else:
            # Transparent pixels (a PNG with some transparency) count as white background.
            arr = np.array(image).astype(np.float32)
            a = arr[..., 3:4] / 255.0
            rgb = (arr[..., :3] * a + 255.0 * (1 - a)).astype(np.uint8)
            rgba = self._remove_background(rgb)
        alpha = rgba[..., 3]
        if float((alpha > 127).mean()) < 0.002:
            raise EngineError("empty", "No subject was found in the picture after removing the background.")
        stray = np.zeros(alpha.shape, bool)
        if tidy:
            before = alpha
            alpha, removed = photo_prep.keep_subject(alpha)
            stray = (before > 127) & (alpha < 8)
            if removed:
                notes.append({"level": "info", "text": f"Removed {removed} stray object{'s' if removed > 1 else ''} "
                                                       "not attached to the subject (pieces of other pictures or "
                                                       "background)."})
        notes += photo_prep.edge_notes(alpha, keep_background)
        x0, y0, x1, y1 = photo_prep.subject_box(alpha)
        size = max(x1 - x0, y1 - y0)
        if size < photo_prep.UPSCALE_BELOW and upscale:
            m = int(size * 0.1) + 4
            cx0, cy0, cx1, cy1 = max(0, x0 - m), max(0, y0 - m), min(rgb.shape[1], x1 + m), min(rgb.shape[0], y1 + m)
            try:
                import torch

                weights = photo_prep.ensure_upscaler(models_dir(), log=lambda t: print(f"[prep] {t}", file=sys.stderr, flush=True))
                big = photo_prep.upscale4(rgb[cy0:cy1, cx0:cx1], weights, "cuda" if torch.cuda.is_available() else "cpu")
                small_alpha = alpha[cy0:cy1, cx0:cx1]
                if keep_background:
                    big_alpha = np.array(Image.fromarray(small_alpha).resize(big.shape[1::-1], Image.BICUBIC))
                else:
                    big_alpha = self._remove_background(big)[..., 3]
                    # Stray objects removed above stay removed.
                    gone = np.array(Image.fromarray(stray[cy0:cy1, cx0:cx1].astype(np.uint8) * 255)
                                    .resize(big.shape[1::-1], Image.BILINEAR)) > 0
                    big_alpha[gone] = 0
                if tidy:
                    big_alpha, _ = photo_prep.keep_subject(big_alpha)
                rgb, alpha = big, big_alpha
                notes.append({"level": "info", "text": f"The subject was small ({size} px), so it was made 4 times bigger "
                                                       "(Real-ESRGAN) before the models see it."})
            except Exception as e:  # noqa: BLE001 - upscaling is an improvement, never a reason to stop
                print(f"[prep] upscaling skipped: {e}", file=sys.stderr, flush=True)
                notes.append({"level": "warn", "text": f"The subject is small ({size} px) and could not be made bigger "
                                                       f"({e}); details will be soft."})
        elif size < photo_prep.UPSCALE_BELOW:
            notes.append({"level": "warn", "text": f"The subject is small ({size} px); details will be soft. Turn on "
                                                   "\"Sharpen small pictures\" or use a larger picture."})
        notes += photo_prep.blur_note(rgb, alpha)
        box = photo_prep.subject_box(alpha)
        if box is None:
            raise EngineError("empty", "No subject was found in the picture after removing the background.")
        # Crop to the subject with a margin (the pipelines recenter it again themselves).
        x0, y0, x1, y1 = box
        side = int(max(x1 - x0, y1 - y0) * 1.15)
        ox, oy = (side - (x1 - x0)) // 2, (side - (y1 - y0)) // 2
        cut = np.zeros((side, side, 4), np.uint8)
        cut[oy:oy + y1 - y0, ox:ox + x1 - x0, :3] = rgb[y0:y1, x0:x1]
        cut[oy:oy + y1 - y0, ox:ox + x1 - x0, 3] = alpha[y0:y1, x0:x1]
        Image.fromarray(cut).save(out_path)
        if source_out:
            # The same square, unmasked and with the picture around the subject, for "restore".
            src = np.full((side, side, 3), 255, np.uint8)
            sx0, sy0 = x0 - ox, y0 - oy
            ax0, ay0, ax1, ay1 = max(sx0, 0), max(sy0, 0), min(sx0 + side, rgb.shape[1]), min(sy0 + side, rgb.shape[0])
            src[ay0 - sy0:ay1 - sy0, ax0 - sx0:ax1 - sx0] = rgb[ay0:ay1, ax0:ax1]
            Image.fromarray(src).save(source_out)
        coverage = float((alpha > 127).mean())
        return {"path": out_path, "width": side, "height": side, "coverage": coverage, "notes": notes}

    def _remove_background(self, rgb):
        """RGBA from rembg. On a plain background (photo_prep.plain_background), colourful parts that
        rembg drops (flames, glows) are added back by colour (photo_prep.add_keyed_parts)."""
        import numpy as np
        from PIL import Image

        import photo_prep

        if self.rembg is None:
            from hy3dgen.rembg import BackgroundRemover

            self.rembg = BackgroundRemover()
        rgba = np.array(self.rembg(Image.fromarray(rgb)).convert("RGBA"))
        colour = photo_prep.plain_background(rgb)
        if colour is not None:
            rgba[..., 3] = photo_prep.add_keyed_parts(rgb, rgba[..., 3], colour)
        return rgba

    # ------------------------------------------------------------ models
    def _load_shape(self, progress: Progress, views: bool = False):
        """The shape model; with `views` the one that takes pictures from several sides. One at a time."""
        import torch

        cuda = torch.cuda.is_available()
        if self.shape is not None and self.shape_views != views:
            self._park_shape(free=True)
        if self.shape is None:
            need_memory(SHAPE_RAM_GB, "loading the shape model")
            progress("load", {"message": "Loading the shape model…"})
            os.environ.setdefault("HY3DGEN_MODELS", models_dir())
            use_low_memory_vae_loader()
            pipe = load_shape_pipeline("cuda" if cuda else "cpu", torch.float16 if cuda else torch.float32,
                                       *((VIEWS_REPO, VIEWS_SUB) if views else (SHAPE_REPO, SHAPE_SUB)))
            # FlashVDM: much faster surface extraction. Its decoder loads in half precision,
            # which the CPU cannot run, so on the CPU it is converted to full precision.
            pipe.enable_flashvdm(mc_algo="mc")
            if not cuda:
                pipe.vae.to(dtype=torch.float32)
            self.shape = pipe
            self.shape_views = views
            print(f"[memory] shape model loaded: {memory_text()}", file=sys.stderr, flush=True)
        elif cuda:
            self.shape.to("cuda")
        return self.shape

    def _park_shape(self, free: bool = False) -> None:
        """Gets the shape model off the GPU. With free=True it is dropped entirely: on 8 GB cards the
        texture models are offloaded to system memory, and a 16 GB PC cannot hold both sets there."""
        import torch

        if self.shape is None:
            return
        if free:
            self.shape = None
        elif torch.cuda.is_available():
            self.shape.to("cpu")
        gc.collect()
        if torch.cuda.is_available():
            torch.cuda.empty_cache()

    def _load_paint(self, texture: int, progress: Progress):
        import torch
        from hy3dgen.texgen.pipelines import Hunyuan3DTexGenConfig

        if not torch.cuda.is_available():
            raise EngineError("no-gpu", "Texturing needs an NVIDIA graphics card (CUDA).")
        if self.paint is not None and self.paint_size == texture:
            return self.paint
        self.paint = None
        gc.collect()
        torch.cuda.empty_cache()
        progress("load", {"message": "Loading the texture models…"})
        base = os.path.join(models_dir(), TEX_REPO)
        cfg = Hunyuan3DTexGenConfig(os.path.join(base, TEX_SUBS[0]), os.path.join(base, PAINT_SUB), PAINT_SUB)
        cfg.texture_size = texture
        cfg.render_size = texture
        use_low_memory_unet_loader()
        if gpu_info()["vramGB"] >= OFFLOAD_BELOW_GB:
            paint = photo_paint_class()(cfg)  # Tencent's normal path: both models stay on the GPU
        else:
            paint = self._on_demand_paint(cfg, progress)
        self.paint = paint
        self.paint_size = texture
        return paint

    @staticmethod
    def _sharpen_views(views):
        """The six generated views are 512 px each; Real-ESRGAN (the photo step's upscaler) makes them
        4x bigger with crisp edges, instead of stretching them. An improvement, never a reason to stop."""
        import numpy as np
        import torch
        from PIL import Image

        import photo_prep

        t0 = time.time()
        try:
            weights = photo_prep.ensure_upscaler(models_dir(), log=lambda t: print(f"[prep] {t}", file=sys.stderr, flush=True))
            device = "cuda" if torch.cuda.is_available() else "cpu"
            big = [Image.fromarray(photo_prep.upscale4(np.array(v.convert("RGB")), weights, device)) for v in views]
            print(f"[texture] views sharpened in {time.time() - t0:.1f} s", file=sys.stderr, flush=True)
            return big
        except Exception as e:  # noqa: BLE001
            print(f"[texture] views not sharpened: {type(e).__name__}: {e}", file=sys.stderr, flush=True)
            return views

    @staticmethod
    def _on_demand_paint(cfg, progress: Progress):
        """Low-memory texturing (GPUs under 14 GB, PCs with 16 GB of RAM). The light-removal model
        (about 2.2 GB) runs wholly on the GPU. The six-view model's UNet (3.4 GB) is loaded straight
        onto the GPU and its small parts take turns there (build_six_view_model). Each is loaded for
        its step and freed afterwards, so they are never in memory together. diffusers' own CPU
        offload is not used: it first moves the whole pipeline, UNet included, into system memory,
        which a 16 GB PC with programs open does not have."""
        import copy

        from hy3dgen.texgen.utils.dehighlight_utils import Light_Shadow_Remover
        from hy3dgen.texgen.utils.multiview_utils import Multiview_Diffusion_Net

        def delight():
            c = copy.copy(cfg)
            c.device = "cuda"
            return Light_Shadow_Remover(c)

        class OnDemandPaint(photo_paint_class()):
            def load_models(self):  # called by Hunyuan3DPaintPipeline.__init__
                self.models["delight_model"] = OnDemandModel("light-removal model", DELIGHT_RAM_GB, delight, progress)
                self.models["multiview_model"] = OnDemandModel("six-view texture model", SIX_VIEW_RAM_GB,
                                                               lambda: build_six_view_model(cfg, "cuda"), progress)

        return OnDemandPaint(cfg)

    # ---------------------------------------------------------- generate
    def _single_legs(self, shape, mesh, front, extra, progress: Progress):
        """A back picture shows the front legs once more, and the shape can get them twice (double_legs.py).
        Returns the shape, made again without the second pair if it has one, and by what that was seen:
        "side" (a side picture does not show it), "front" (the front photo alone does not give it) or None."""
        import numpy as np
        from PIL import ImageOps

        import double_legs
        from hy3dgen.shapegen import FaceReducer, FloaterRemover

        light = lambda m: FaceReducer()(FloaterRemover()(m), max_facenum=20000)
        sides = {name: picture for name, picture in extra.items() if name in OTHER_SIDE}
        try:
            simple = light(mesh.copy())
            if len(double_legs.leg_pairs(simple)) != 2:
                return mesh, None
            if sides:
                pair = double_legs.unseen_pair(simple, sides)
            else:
                progress("shape", {"message": "Checking the legs against the front photo…"})
                pair = double_legs.doubled_pair(simple, light(shape({"front": front}, SHAPE_STEPS)))
            if pair is None:
                return mesh, None
            print(f"[shape] the legs were built twice (second pair at {pair.depth:.2f} of the length): "
                  "made again with one pair", file=sys.stderr, flush=True)
            progress("shape", {"message": "Building the shape again without the repeated legs…"})
            if sides:
                # Front and both sides say where everything is. The back picture is left out here, as it is
                # what puts legs at the back; it is still painted on.
                missing = missing_side(sides)
                if missing is not None:
                    sides[missing] = ImageOps.mirror(sides[OTHER_SIDE[missing]])
                fixed = shape({"front": front, **sides}, VIEWS_STEPS)
            else:
                pixels = np.asarray(front).reshape(-1, 4)
                color = np.median(pixels[pixels[:, 3] > 200][:, :3], axis=0)
                fixed = shape({"front": front, "left": double_legs.side_without(simple, pair, color), "back": extra["back"]}, VIEWS_STEPS)
            if len(double_legs.leg_pairs(light(fixed.copy()))) > 1:
                print("[shape] still two pairs of legs: first shape kept", file=sys.stderr, flush=True)
                return mesh, None
            return fixed, "side" if sides else "front"
        except (ValueError, IndexError, RuntimeError) as e:
            import torch

            if isinstance(e, torch.cuda.OutOfMemoryError):
                raise
            print(f"[shape] legs not checked: {e}", file=sys.stderr, flush=True)
            return mesh, None

    def generate(self, cutout_path: str, out_path: str, faces: int, texture: int, textured: bool,
                 seed: int, octree: int, progress: Progress, photo_match: bool = True,
                 clean_colors: bool = True, mirror_hidden: bool = True,
                 views: Optional[Dict[str, str]] = None) -> Dict[str, Any]:
        """`views`: cut-outs of the same creature from other sides, name (EXTRA_VIEWS) -> path."""
        import torch
        from PIL import Image
        from hy3dgen.shapegen import DegenerateFaceRemover, FaceReducer, FloaterRemover

        if not models_present():
            raise EngineError("models", "The models are not downloaded yet.")
        views = views or {}
        if any(name not in EXTRA_VIEWS for name in views):
            raise EngineError("args", f"Unknown view; known are {', '.join(EXTRA_VIEWS)}.")
        if views and not views_present():
            raise EngineError("views-model", "The model for side and back pictures is not downloaded yet.")
        if texture not in (1024, 2048):
            raise EngineError("args", "Texture size must be 1024 or 2048.")
        if not 500 <= faces <= 200000:
            raise EngineError("args", "Triangle count must be between 500 and 200,000.")
        if textured and not torch.cuda.is_available():
            raise EngineError("no-gpu", "Texturing needs an NVIDIA graphics card (CUDA).")
        image = Image.open(cutout_path).convert("RGBA")
        extra = {name: Image.open(path).convert("RGBA") for name, path in views.items()}
        times: Dict[str, float] = {}
        t0 = time.time()
        if torch.cuda.is_available():
            torch.cuda.reset_peak_memory_stats()
        try:
            pipe = self._load_shape(progress, views=bool(extra))
            progress("shape", {"message": f"Building the shape from {len(extra) + 1} pictures…" if extra else "Building the shape…"})
            t = time.time()
            shape = lambda pictures, steps: pipe(
                image=pictures, num_inference_steps=steps, octree_resolution=octree, num_chunks=20000,
                generator=torch.manual_seed(seed), output_type="trimesh")[0]
            mesh = shape({"front": image, **extra}, VIEWS_STEPS) if extra else shape(image, SHAPE_STEPS)
            legs_corrected = None
            if "back" in extra:
                mesh, legs_corrected = self._single_legs(shape, mesh, image, extra, progress)
            times["shape"] = round(time.time() - t, 1)
            del pipe, shape  # the last references besides self.shape, so _park_shape(free=True) really frees it
            self._park_shape(free=textured and gpu_info()["vramGB"] < OFFLOAD_BELOW_GB)
            print(f"[memory] after the shape: {memory_text()}", file=sys.stderr, flush=True)

            progress("lowpoly", {"message": f"Reducing to about {faces:,} triangles…"})
            t = time.time()
            high_faces = int(len(mesh.faces))
            mesh = FloaterRemover()(mesh)
            mesh = DegenerateFaceRemover()(mesh)
            mesh = FaceReducer()(mesh, max_facenum=faces)
            mesh = drop_floating(mesh)
            times["lowpoly"] = round(time.time() - t, 1)

            photo_info: Dict[str, Any] = {}
            if textured:
                paint = self._load_paint(texture, progress)
                paint.use_photo = photo_match
                paint.clean_colors = clean_colors
                paint.mirror_hidden = mirror_hidden
                paint.extra_photos = extra
                paint.sharpen_views = self._sharpen_views
                progress("texture", {"message": "Painting the texture (this is the slow part)…"})
                t = time.time()
                mesh = paint(mesh, image=image)
                times["texture"] = round(time.time() - t, 1)
                photo_info = dict(getattr(paint, "bake_info", {}))
        except torch.cuda.OutOfMemoryError as e:  # type: ignore[attr-defined]
            self._park_shape()
            self.paint = None
            gc.collect()
            torch.cuda.empty_cache()
            raise EngineError("memory", "The graphics card ran out of memory. Close other programs that use the GPU "
                                        "(games, browsers with 3D tabs) or choose a 1024 texture, then try again.") from e
        smooth_normals(mesh)
        not_metal(mesh)
        mesh.export(out_path, include_normals=True)
        peak = torch.cuda.max_memory_allocated() / 1024**2 if torch.cuda.is_available() else None
        return {
            "path": out_path,
            "vertices": int(len(mesh.vertices)),
            "triangles": int(len(mesh.faces)),
            "highTriangles": high_faces,
            "textured": textured,
            "seconds": round(time.time() - t0, 1),
            "times": times,
            "peakMB": round(peak) if peak else None,
            # How the photo was used for the texture: overlap with the model's silhouette (below
            # photo_bake.MIN_OVERLAP the photo is not projected) and the colour match.
            "photo": photo_info,
            "legsCorrected": legs_corrected,  # "side" or "front": a pair of legs the back picture repeated was left out (_single_legs)
        }
