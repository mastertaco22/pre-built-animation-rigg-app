"""
Photo -> textured low-poly 3D model with Stable Fast 3D (SF3D) by Stability AI.

This module wraps SF3D's own code (downloaded at install time, see SF3D_SRC) for the
Creature Auto Rigger desktop app. Nothing here re-implements the model: it picks a device,
loads the official weights from Hugging Face, removes the photo's background with rembg and
calls SF3D's `run_image`, exactly like SF3D's run.py does.

Powered by Stability AI. Stable Fast 3D is licensed under the Stability AI Community License.
"""
from __future__ import annotations

import os
import sys
import time
from typing import Any, Callable, Dict, Optional, Tuple

MODEL_REPO = "stabilityai/stable-fast-3d"
MODEL_PAGE = "https://huggingface.co/stabilityai/stable-fast-3d"
# SF3D needs about 6 GB of graphics memory with the default settings.
MIN_VRAM_GB = 5.5

Progress = Callable[[str, Dict[str, Any]], None]


def add_sf3d_to_path() -> None:
    src = os.environ.get("SF3D_SRC")
    if src and src not in sys.path:
        sys.path.insert(0, src)


class EngineError(Exception):
    """An error with a code the app turns into advice (gated, token, offline, memory...)."""

    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


def pick_device() -> Tuple[str, str]:
    """Returns (device, human-readable reason)."""
    import torch

    if os.environ.get("SF3D_USE_CPU", "0") == "1":
        return "cpu", "CPU chosen in settings (slow: about 1-3 minutes per model)."
    if torch.cuda.is_available():
        props = torch.cuda.get_device_properties(0)
        gb = props.total_memory / 1024**3
        if gb >= MIN_VRAM_GB:
            return "cuda", f"{props.name} ({gb:.0f} GB)"
        return "cpu", (
            f"{props.name} has {gb:.1f} GB of graphics memory; SF3D needs about 6 GB, "
            "so the CPU is used instead (slow: about 1-3 minutes per model)."
        )
    return "cpu", "No NVIDIA graphics card found, so the CPU is used (slow: about 1-3 minutes per model)."


_baker_patched = False


def patch_texture_baker() -> None:
    """
    The prebuilt texture_baker wheel only contains SF3D's CPU kernels (building the CUDA ones
    would need the CUDA toolkit and Visual Studio on the user's PC). When the model runs on the
    GPU, hand the baker CPU copies of its inputs and move the result back. Same results; the
    bake (a few hundred ms) runs on the CPU.
    """
    global _baker_patched
    if _baker_patched:
        return
    import torch
    from texture_baker import TextureBaker

    def has_kernel(key: str) -> bool:
        try:
            return bool(torch._C._dispatch_has_kernel_for_dispatch_key("texture_baker_cpp::rasterize", key))
        except Exception:
            return False

    orig_rasterize = TextureBaker.rasterize
    orig_interpolate = TextureBaker.interpolate

    def rasterize(self, uv, face_indices, bake_resolution):
        if uv.device.type == "cpu" or has_kernel(uv.device.type.upper()):
            return orig_rasterize(self, uv, face_indices, bake_resolution)
        return orig_rasterize(self, uv.cpu(), face_indices.cpu(), bake_resolution).to(uv.device)

    def interpolate(self, attr, rast, face_indices):
        if attr.device.type == "cpu" or has_kernel(attr.device.type.upper()):
            return orig_interpolate(self, attr, rast, face_indices)
        return orig_interpolate(self, attr.cpu(), rast.cpu(), face_indices.cpu()).to(attr.device)

    TextureBaker.rasterize = rasterize
    TextureBaker.interpolate = interpolate
    _baker_patched = True


def _hf_error(e: Exception) -> EngineError:
    from huggingface_hub.utils import GatedRepoError, HfHubHTTPError, LocalEntryNotFoundError, RepositoryNotFoundError

    if isinstance(e, GatedRepoError):
        return EngineError(
            "gated",
            "Hugging Face refused the download: the Stable Fast 3D license has not been accepted for this "
            f"account. Open {MODEL_PAGE}, log in with the account your token belongs to, accept the "
            "license, then try again.",
        )
    if isinstance(e, RepositoryNotFoundError) or (isinstance(e, HfHubHTTPError) and getattr(e.response, "status_code", 0) == 401):
        return EngineError("token", "Hugging Face did not accept the access token. Paste a valid token (Read access) and try again.")
    if isinstance(e, LocalEntryNotFoundError):
        return EngineError("offline", "Could not reach Hugging Face to download the model. Check the internet connection (needed once).")
    return EngineError("download", f"Downloading the model failed: {e}")


class Engine:
    def __init__(self) -> None:
        add_sf3d_to_path()
        self.model = None
        self.device: Optional[str] = None
        self.device_reason = ""
        self.rembg_session = None

    def info(self) -> Dict[str, Any]:
        import torch

        device, reason = pick_device()
        gpu = torch.cuda.get_device_name(0) if torch.cuda.is_available() else None
        return {
            "torch": torch.__version__,
            "cuda": torch.version.cuda,
            "cudaAvailable": torch.cuda.is_available(),
            "gpu": gpu,
            "device": device,
            "deviceReason": reason,
            "loaded": self.model is not None,
        }

    def load(self, progress: Progress) -> None:
        if self.model is not None:
            return
        import torch

        patch_texture_baker()
        from huggingface_hub import hf_hub_download

        progress("download", {"message": "Downloading the model from Hugging Face (about 3 GB, only the first time)…"})
        try:
            config_path = hf_hub_download(repo_id=MODEL_REPO, filename="config.yaml")
            weight_path = hf_hub_download(repo_id=MODEL_REPO, filename="model.safetensors")
        except Exception as e:  # noqa: BLE001 - turned into advice for the user
            raise _hf_error(e) from e

        from sf3d.system import SF3D

        self.device, self.device_reason = pick_device()
        progress("load", {"message": f"Loading the model on {'the GPU' if self.device == 'cuda' else 'the CPU'}…"})
        try:
            # SF3D.from_pretrained also fetches DINOv2 and CLIP weights the first time.
            model = SF3D.from_pretrained(os.path.dirname(config_path), config_name="config.yaml", weight_name=os.path.basename(weight_path))
        except Exception as e:  # noqa: BLE001
            if "huggingface" in type(e).__module__ or "Hf" in type(e).__name__:
                raise _hf_error(e) from e
            raise
        model.to(self.device)
        model.eval()
        self.model = model
        if self.device == "cuda":
            torch.cuda.empty_cache()

    def cutout(self, image_path: str, out_path: str, foreground_ratio: float = 0.85, keep_background: bool = False) -> Dict[str, Any]:
        """Removes the background (rembg) and centers the subject, like SF3D's run.py."""
        import numpy as np
        import rembg
        from PIL import Image
        from sf3d.utils import remove_background, resize_foreground

        image = Image.open(image_path)
        image = image.convert("RGBA")
        if keep_background:
            # The photo already has a transparent background: only center it.
            if image.getextrema()[3][0] == 255:
                raise EngineError("no-alpha", "This photo has no transparent background. Turn background removal back on.")
        else:
            if self.rembg_session is None:
                self.rembg_session = rembg.new_session()
            image = remove_background(image, self.rembg_session, force=True)
        alpha = np.array(image)[:, :, 3]
        coverage = float((alpha > 127).mean())
        if coverage < 0.002:
            raise EngineError("empty", "No subject was found in the photo after removing the background.")
        image = resize_foreground(image, foreground_ratio)
        image.save(out_path)
        return {"path": out_path, "width": image.width, "height": image.height, "coverage": coverage}

    def generate(self, cutout_path: str, out_path: str, texture: int, remesh: str, vertices: int, progress: Progress) -> Dict[str, Any]:
        import torch
        from contextlib import nullcontext
        from PIL import Image

        if remesh not in ("none", "triangle", "quad"):
            raise EngineError("args", f"Unknown remesh option {remesh!r}.")
        if texture not in (512, 1024, 2048):
            raise EngineError("args", "Texture size must be 512, 1024 or 2048.")
        self.load(progress)
        image = Image.open(cutout_path).convert("RGBA")
        progress("generate", {"message": "Building the 3D model…"})
        t0 = time.time()
        if self.device == "cuda":
            torch.cuda.reset_peak_memory_stats()
        try:
            with torch.no_grad():
                ctx = torch.autocast(device_type="cuda", dtype=torch.bfloat16) if self.device == "cuda" else nullcontext()
                with ctx:
                    mesh, _glob = self.model.run_image(
                        image,
                        bake_resolution=texture,
                        remesh=remesh,
                        vertex_count=vertices if remesh != "none" else -1,
                    )
        except torch.cuda.OutOfMemoryError as e:  # type: ignore[attr-defined]
            torch.cuda.empty_cache()
            raise EngineError("memory", "The graphics card ran out of memory. Try a smaller texture size, or choose the CPU in settings.") from e
        mesh.export(out_path, include_normals=True)
        peak = torch.cuda.max_memory_allocated() / 1024**2 if self.device == "cuda" else None
        return {
            "path": out_path,
            "vertices": int(len(mesh.vertices)),
            "triangles": int(len(mesh.faces)),
            "seconds": round(time.time() - t0, 1),
            "device": self.device,
            "peakMB": round(peak) if peak else None,
        }
