"""
Photo -> textured low-poly 3D model with Tencent Hunyuan3D 2.0, for Creature Auto Rigger.

This wraps Tencent's own code (downloaded at install time, see HY3D_SRC); nothing here
re-implements the models. The steps are the ones of Hunyuan3D-2's gradio_app.py:

  1. background removal (rembg)              - hy3dgen.rembg.BackgroundRemover
  2. shape: Hunyuan3D-DiT-v2-mini-Turbo      - Hunyuan3DDiTFlowMatchingPipeline (+ FlashVDM on GPU)
  3. clean-up + low poly: floaters, degenerate faces, quadric reduction to the target face count
  4. texture: Hunyuan3D-Paint-v2-0-Turbo     - Hunyuan3DPaintPipeline (UV unwrap, delight, 6 views, bake)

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

# Only the files the pipelines read (the repos also hold the same weights in other formats).
DOWNLOADS = [
    (SHAPE_REPO, [f"{SHAPE_SUB}/config.yaml", f"{SHAPE_SUB}/model.fp16.safetensors",
                  f"{SHAPE_VAE_SUB}/config.yaml", f"{SHAPE_VAE_SUB}/model.fp16.safetensors"], []),
    # Tencent's paint UNet loader reads unet/diffusion_pytorch_model.bin. The .safetensors next to it
    # holds different weights (checked tensor by tensor), so it is the one left out.
    (TEX_REPO, [f"{TEX_SUBS[0]}/*", f"{PAINT_SUB}/*"], [f"{PAINT_SUB}/unet/diffusion_pytorch_model.safetensors"]),
]
PAINT_UNET_FILE = "diffusion_pytorch_model.bin"

# Below this much graphics memory the texture models are offloaded to system memory.
OFFLOAD_BELOW_GB = 14.0
MIN_GPU_GB = 5.5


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


def download_size_mb() -> Optional[int]:
    """Total size of the files download_models fetches, from the Hugging Face API (None if offline)."""
    import fnmatch

    from huggingface_hub import HfApi

    try:
        total = 0
        for repo, allow, ignore in DOWNLOADS:
            info = HfApi().model_info(repo, files_metadata=True)
            for f in info.siblings:
                name = f.rfilename
                if any(fnmatch.fnmatch(name, a) for a in allow) and not any(fnmatch.fnmatch(name, i) for i in ignore):
                    total += f.size or 0
        return total // (1024 * 1024)
    except Exception:  # noqa: BLE001 - the progress bar just shows no total
        return None


def download_models(progress: Progress) -> None:
    """Downloads the model files into HY3DGEN_MODELS/<repo>/<subfolder> (about 17.5 GB, once)."""
    from huggingface_hub import snapshot_download

    base = models_dir()
    for repo, allow, ignore in DOWNLOADS:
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


def load_paint_unet(unet_dir: str, dtype):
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
    state = {k: v.to(dtype) for k, v in state.items()}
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
            unet = load_paint_unet(os.path.join(path, "unet"), kwargs.get("torch_dtype", torch.float32))
            # unet=None makes diffusers skip that component (its type check cannot handle this custom
            # class); the pipeline's constructor only registers it, so it is registered afterwards.
            pipe = real.from_pretrained(path, unet=None, **kwargs)
            pipe.register_modules(unet=unet)
            return pipe

    multiview_utils.DiffusionPipeline = LowMemoryDiffusionPipeline


class Engine:
    def __init__(self) -> None:
        add_source_to_path()
        self.shape = None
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
                "deviceReason": reason, "modelsPresent": models_present()}

    # ----------------------------------------------------------- cut-out
    def cutout(self, image_path: str, out_path: str, keep_background: bool = False) -> Dict[str, Any]:
        import numpy as np
        from PIL import Image

        image = Image.open(image_path)
        image = image.convert("RGBA")
        if keep_background:
            if image.getextrema()[3][0] == 255:
                raise EngineError("no-alpha", "This picture has no transparent background. Turn background removal back on.")
        else:
            if self.rembg is None:
                from hy3dgen.rembg import BackgroundRemover

                self.rembg = BackgroundRemover()
            image = self.rembg(image.convert("RGB"))
        alpha = np.array(image)[:, :, 3]
        coverage = float((alpha > 127).mean())
        if coverage < 0.002:
            raise EngineError("empty", "No subject was found in the picture after removing the background.")
        # Crop to the subject with a margin (the pipelines recenter it again themselves).
        ys, xs = np.nonzero(alpha > 10)
        x0, x1, y0, y1 = xs.min(), xs.max() + 1, ys.min(), ys.max() + 1
        side = int(max(x1 - x0, y1 - y0) * 1.15)
        canvas = Image.new("RGBA", (side, side), (255, 255, 255, 0))
        canvas.paste(image.crop((x0, y0, x1, y1)), ((side - (x1 - x0)) // 2, (side - (y1 - y0)) // 2))
        canvas.save(out_path)
        return {"path": out_path, "width": side, "height": side, "coverage": coverage}

    # ------------------------------------------------------------ models
    def _load_shape(self, progress: Progress):
        import torch
        from hy3dgen.shapegen import Hunyuan3DDiTFlowMatchingPipeline

        cuda = torch.cuda.is_available()
        if self.shape is None:
            progress("load", {"message": "Loading the shape model…"})
            os.environ.setdefault("HY3DGEN_MODELS", models_dir())
            pipe = Hunyuan3DDiTFlowMatchingPipeline.from_pretrained(
                SHAPE_REPO, subfolder=SHAPE_SUB, use_safetensors=True,
                device="cuda" if cuda else "cpu", dtype=torch.float16 if cuda else torch.float32)
            # FlashVDM: much faster surface extraction. Its decoder loads in half precision,
            # which the CPU cannot run, so on the CPU it is converted to full precision.
            pipe.enable_flashvdm(mc_algo="mc")
            if not cuda:
                pipe.vae.to(dtype=torch.float32)
            self.shape = pipe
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
        from hy3dgen.texgen.pipelines import Hunyuan3DPaintPipeline, Hunyuan3DTexGenConfig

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
        offload = gpu_info()["vramGB"] < OFFLOAD_BELOW_GB
        if offload:
            # Build the models in system memory; the offload hooks move each part to the GPU
            # only while it runs (loading them on the GPU first would need all of it at once).
            cfg.device = "cpu"
        use_low_memory_unet_loader()
        paint = Hunyuan3DPaintPipeline(cfg)
        if offload:
            paint.enable_model_cpu_offload(device="cuda")
        self.paint = paint
        self.paint_size = texture
        return paint

    # ---------------------------------------------------------- generate
    def generate(self, cutout_path: str, out_path: str, faces: int, texture: int, textured: bool,
                 seed: int, octree: int, progress: Progress) -> Dict[str, Any]:
        import torch
        from PIL import Image
        from hy3dgen.shapegen import DegenerateFaceRemover, FaceReducer, FloaterRemover

        if not models_present():
            raise EngineError("models", "The models are not downloaded yet.")
        if texture not in (1024, 2048):
            raise EngineError("args", "Texture size must be 1024 or 2048.")
        if not 500 <= faces <= 200000:
            raise EngineError("args", "Triangle count must be between 500 and 200,000.")
        if textured and not torch.cuda.is_available():
            raise EngineError("no-gpu", "Texturing needs an NVIDIA graphics card (CUDA).")
        image = Image.open(cutout_path).convert("RGBA")
        times: Dict[str, float] = {}
        t0 = time.time()
        if torch.cuda.is_available():
            torch.cuda.reset_peak_memory_stats()
        try:
            pipe = self._load_shape(progress)
            progress("shape", {"message": "Building the shape…"})
            t = time.time()
            mesh = pipe(image=image, num_inference_steps=5, octree_resolution=octree, num_chunks=20000,
                        generator=torch.manual_seed(seed), output_type="trimesh")[0]
            times["shape"] = round(time.time() - t, 1)
            self._park_shape(free=textured and gpu_info()["vramGB"] < OFFLOAD_BELOW_GB)

            progress("lowpoly", {"message": f"Reducing to about {faces:,} triangles…"})
            t = time.time()
            high_faces = int(len(mesh.faces))
            mesh = FloaterRemover()(mesh)
            mesh = DegenerateFaceRemover()(mesh)
            mesh = FaceReducer()(mesh, max_facenum=faces)
            times["lowpoly"] = round(time.time() - t, 1)

            if textured:
                paint = self._load_paint(texture, progress)
                progress("texture", {"message": "Painting the texture (this is the slow part)…"})
                t = time.time()
                mesh = paint(mesh, image=image)
                times["texture"] = round(time.time() - t, 1)
        except torch.cuda.OutOfMemoryError as e:  # type: ignore[attr-defined]
            self._park_shape()
            self.paint = None
            gc.collect()
            torch.cuda.empty_cache()
            raise EngineError("memory", "The graphics card ran out of memory. Close other programs that use the GPU "
                                        "(games, browsers with 3D tabs) or choose a 1024 texture, then try again.") from e
        smooth_normals(mesh)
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
        }
