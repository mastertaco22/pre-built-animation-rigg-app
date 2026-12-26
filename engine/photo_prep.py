"""Gets a photo ready for the shape and texture models (the cut-out step of Create from photo).

1. Background removal (rembg, done by the caller).
2. Stray objects: parts of the cut-out that are not connected to the subject (a piece of another
   picture at the edge, a speck of background) are removed; parts at least TIDY_KEEP of the
   subject's size are kept, since a creature can have a separate tail flame or wing.
3. Small photos are made 4 times bigger with Real-ESRGAN (x4plus anime 6B, by Xintao Wang et al.,
   BSD-3-Clause; 18 MB, downloaded once from the project's GitHub release). The models see a
   512 px picture, so a 150 px screenshot otherwise reaches them as a blur. The upscaler sharpens
   edges and flat colours; it cannot recover detail that is not in the picture.
4. Checks, reported as notes: subject cut off at the picture's edge, a blurry picture, a very small
   one.

It does not judge anatomy or perspective (an extra leg, a body seen from two angles at once):
that needs a large image-understanding and image-editing model, which does not fit next to
Hunyuan3D on an 8 GB card and would guess. The app's touch-up brush paints such parts out.
"""

from __future__ import annotations

import hashlib
import os
import urllib.request
from typing import Any, Callable, Dict, List, Optional, Tuple

import numpy as np

UPSCALER_URL = "https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.2.4/RealESRGAN_x4plus_anime_6B.pth"
UPSCALER_SHA256 = "f872d837d3c90ed2e05227bed711af5671a6fd1c9f7d7e91c911a61f155e99da"
UPSCALER_FILE = "RealESRGAN_x4plus_anime_6B.pth"
# Upscale when the subject's longer side is below this (the models work at 512 px).
UPSCALE_BELOW = 512
# Do not make the result larger than this on its longer side.
UPSCALE_MAX = 2048
# Unconnected parts at least this share of the subject's area are kept.
TIDY_KEEP = 0.08
# Variance of the Laplacian (on the subject, at 512 px) below which a picture counts as blurry.
BLURRY_BELOW = 60.0

Note = Dict[str, str]


# --------------------------------------------------------------------------- Real-ESRGAN network
def _rrdb_net(num_block: int = 6, num_feat: int = 64, num_grow: int = 32):
    """The RRDBNet of ESRGAN / Real-ESRGAN (x4), with the parameter names of the released weights."""
    import torch
    from torch import nn
    import torch.nn.functional as F

    class DenseBlock(nn.Module):
        def __init__(self):
            super().__init__()
            self.conv1 = nn.Conv2d(num_feat, num_grow, 3, 1, 1)
            self.conv2 = nn.Conv2d(num_feat + num_grow, num_grow, 3, 1, 1)
            self.conv3 = nn.Conv2d(num_feat + 2 * num_grow, num_grow, 3, 1, 1)
            self.conv4 = nn.Conv2d(num_feat + 3 * num_grow, num_grow, 3, 1, 1)
            self.conv5 = nn.Conv2d(num_feat + 4 * num_grow, num_feat, 3, 1, 1)
            self.act = nn.LeakyReLU(0.2, inplace=True)

        def forward(self, x):
            x1 = self.act(self.conv1(x))
            x2 = self.act(self.conv2(torch.cat((x, x1), 1)))
            x3 = self.act(self.conv3(torch.cat((x, x1, x2), 1)))
            x4 = self.act(self.conv4(torch.cat((x, x1, x2, x3), 1)))
            x5 = self.conv5(torch.cat((x, x1, x2, x3, x4), 1))
            return x5 * 0.2 + x

    class RRDB(nn.Module):
        def __init__(self):
            super().__init__()
            self.rdb1, self.rdb2, self.rdb3 = DenseBlock(), DenseBlock(), DenseBlock()

        def forward(self, x):
            return self.rdb3(self.rdb2(self.rdb1(x))) * 0.2 + x

    class RRDBNet(nn.Module):
        def __init__(self):
            super().__init__()
            self.conv_first = nn.Conv2d(3, num_feat, 3, 1, 1)
            self.body = nn.Sequential(*[RRDB() for _ in range(num_block)])
            self.conv_body = nn.Conv2d(num_feat, num_feat, 3, 1, 1)
            self.conv_up1 = nn.Conv2d(num_feat, num_feat, 3, 1, 1)
            self.conv_up2 = nn.Conv2d(num_feat, num_feat, 3, 1, 1)
            self.conv_hr = nn.Conv2d(num_feat, num_feat, 3, 1, 1)
            self.conv_last = nn.Conv2d(num_feat, 3, 3, 1, 1)
            self.act = nn.LeakyReLU(0.2, inplace=True)

        def forward(self, x):
            feat = self.conv_first(x)
            feat = feat + self.conv_body(self.body(feat))
            feat = self.act(self.conv_up1(F.interpolate(feat, scale_factor=2, mode="nearest")))
            feat = self.act(self.conv_up2(F.interpolate(feat, scale_factor=2, mode="nearest")))
            return self.conv_last(self.act(self.conv_hr(feat)))

    return RRDBNet()


def upscaler_path(models_dir: str) -> str:
    return os.path.join(models_dir, "realesrgan", UPSCALER_FILE)


def ensure_upscaler(models_dir: str, log: Callable[[str], None] = lambda _: None) -> str:
    """The upscaler's weights, downloaded (18 MB) and checked the first time."""
    path = upscaler_path(models_dir)
    if os.path.exists(path):
        return path
    os.makedirs(os.path.dirname(path), exist_ok=True)
    log("downloading the upscaler (Real-ESRGAN, 18 MB)")
    tmp = path + ".part"
    with urllib.request.urlopen(UPSCALER_URL, timeout=120) as r, open(tmp, "wb") as f:
        while True:
            chunk = r.read(1 << 20)
            if not chunk:
                break
            f.write(chunk)
    with open(tmp, "rb") as f:
        digest = hashlib.sha256(f.read()).hexdigest()
    if digest != UPSCALER_SHA256:
        os.remove(tmp)
        raise RuntimeError("the downloaded upscaler does not match its checksum")
    os.replace(tmp, path)
    return path


_NET = None


def upscale4(rgb: np.ndarray, weights: str, device: str = "cpu", tile: int = 192) -> np.ndarray:
    """Real-ESRGAN x4 on an H x W x 3 uint8 picture, in tiles (with overlap) to bound memory."""
    import torch

    global _NET
    if _NET is None:
        net = _rrdb_net()
        state = torch.load(weights, map_location="cpu", weights_only=True)
        net.load_state_dict(state.get("params_ema", state), strict=True)
        _NET = net.eval()
    net = _NET.to(device)
    half = device == "cuda"
    if half:
        net = net.half()
    x = torch.from_numpy(rgb).permute(2, 0, 1)[None].float().div(255).to(device)
    if half:
        x = x.half()
    h, w = rgb.shape[:2]
    out = torch.zeros((1, 3, h * 4, w * 4), dtype=x.dtype, device=device)
    pad = 16
    with torch.no_grad():
        for y0 in range(0, h, tile):
            for x0 in range(0, w, tile):
                y1, x1 = min(y0 + tile, h), min(x0 + tile, w)
                ya, xa, yb, xb = max(y0 - pad, 0), max(x0 - pad, 0), min(y1 + pad, h), min(x1 + pad, w)
                part = net(x[:, :, ya:yb, xa:xb])
                out[:, :, y0 * 4:y1 * 4, x0 * 4:x1 * 4] = part[:, :, (y0 - ya) * 4:(y0 - ya + y1 - y0) * 4,
                                                               (x0 - xa) * 4:(x0 - xa + x1 - x0) * 4]
    if half:
        _NET.float()
    _NET.to("cpu")
    return (out[0].float().clamp(0, 1).permute(1, 2, 0).cpu().numpy() * 255 + 0.5).astype(np.uint8)


# --------------------------------------------------------------------------------- tidy and checks
def keep_subject(alpha: np.ndarray) -> Tuple[np.ndarray, int]:
    """Removes the parts of a cut-out (alpha, H x W uint8) that are not connected to the subject and
    are smaller than TIDY_KEEP of it. Returns the new alpha and how many parts were removed."""
    import cv2

    solid = (alpha > 127).astype(np.uint8)
    n, labels, stats, _ = cv2.connectedComponentsWithStats(solid, connectivity=8)
    if n <= 2:
        return alpha, 0
    areas = stats[1:, cv2.CC_STAT_AREA]
    biggest = areas.max()
    drop = [i + 1 for i, a in enumerate(areas) if a < TIDY_KEEP * biggest]
    if not drop:
        return alpha, 0
    gone = np.isin(labels, drop)
    # Also take the soft edge around a removed part.
    gone = cv2.dilate(gone.astype(np.uint8), np.ones((5, 5), np.uint8)) > 0
    kept = ((solid > 0) & ~np.isin(labels, drop)).astype(np.uint8)
    keep = cv2.dilate(kept, np.ones((5, 5), np.uint8)) > 0
    out = alpha.copy()
    out[gone & ~keep] = 0
    return out, len(drop)


def subject_box(alpha: np.ndarray) -> Optional[Tuple[int, int, int, int]]:
    ys, xs = np.nonzero(alpha > 127)
    if len(xs) == 0:
        return None
    return int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1


def edge_notes(alpha: np.ndarray, keep_background: bool) -> List[Note]:
    """Where the subject touches the picture's edge it is probably cut off there."""
    if keep_background:
        return []
    h, w = alpha.shape
    solid = alpha > 127
    band = max(2, round(0.004 * max(h, w)))
    sides = [name for name, strip, length in (("top", solid[:band], w), ("bottom", solid[-band:], w),
                                              ("left", solid[:, :band], h), ("right", solid[:, -band:], h))
             if strip.any(axis=0 if name in ("top", "bottom") else 1).sum() > 0.03 * length]
    if not sides:
        return []
    return [{"level": "warn", "text": f"The subject touches the {', '.join(sides)} edge of the picture, so it may be "
                                      "cut off there. The model will invent what is missing; a picture with the whole "
                                      "body in view works better."}]


def blur_note(rgb: np.ndarray, alpha: np.ndarray) -> List[Note]:
    import cv2

    box = subject_box(alpha)
    if box is None:
        return []
    x0, y0, x1, y1 = box
    crop = cv2.cvtColor(rgb[y0:y1, x0:x1], cv2.COLOR_RGB2GRAY)
    k = 512 / max(crop.shape)
    crop = cv2.resize(crop, (max(1, round(crop.shape[1] * k)), max(1, round(crop.shape[0] * k))),
                      interpolation=cv2.INTER_AREA if k < 1 else cv2.INTER_CUBIC)
    inside = cv2.resize((alpha[y0:y1, x0:x1] > 127).astype(np.uint8), crop.shape[::-1]) > 0
    inside = cv2.erode(inside.astype(np.uint8), np.ones((9, 9), np.uint8)) > 0
    if inside.sum() < 500:
        return []
    sharp = float(cv2.Laplacian(crop, cv2.CV_64F)[inside].var())
    if sharp >= BLURRY_BELOW:
        return []
    return [{"level": "warn", "text": f"The picture is blurry (sharpness {sharp:.0f}; {BLURRY_BELOW:.0f} or more is "
                                      "sharp), so eyes and small details will be soft on the model. A sharper or "
                                      "larger picture gives a better texture."}]


# ------------------------------------------------------------------------------- plain backgrounds
# A background counts as plain when this share of the picture's border is within PLAIN_DE (Lab
# Delta E) of the border's median colour.
PLAIN_SHARE = 0.85
PLAIN_DE = 12.0
# Pixels connected to the border and within KEY_DE of the background colour are background; the
# edge fades out from KEY_DE to KEY_DE * KEY_SOFT.
KEY_DE = 14.0
KEY_SOFT = 2.2
# Keyed pixels are added to rembg's cut only when this colourful (Lab chroma): flames and glows are,
# ground shadows (grey) are not.
ADD_MIN_CHROMA = 22.0


def plain_background(rgb: np.ndarray) -> Optional[np.ndarray]:
    """The background colour (Lab) when the picture's border is one plain colour (a studio shot,
    a render or a drawing on white), else None."""
    import cv2

    lab = cv2.cvtColor(rgb, cv2.COLOR_RGB2LAB).astype(np.float32)
    lab[..., 0] *= 100 / 255
    lab[..., 1:] -= 128
    b = max(2, round(0.01 * max(rgb.shape[:2])))
    border = np.concatenate([lab[:b].reshape(-1, 3), lab[-b:].reshape(-1, 3),
                             lab[:, :b].reshape(-1, 3), lab[:, -b:].reshape(-1, 3)])
    colour = np.median(border, axis=0)
    if float((np.linalg.norm(border - colour, axis=1) < PLAIN_DE).mean()) < PLAIN_SHARE:
        return None
    return colour


def key_out(rgb: np.ndarray, colour: np.ndarray) -> np.ndarray:
    """Alpha (uint8) for a picture on a plain background of `colour` (Lab): the background is what is
    connected to the border and close to that colour, so a white patch inside the subject stays,
    and soft parts such as flames and glows are kept, fading out at their edge."""
    import cv2

    lab = cv2.cvtColor(rgb, cv2.COLOR_RGB2LAB).astype(np.float32)
    lab[..., 0] *= 100 / 255
    lab[..., 1:] -= 128
    dist = np.linalg.norm(lab - colour, axis=2)
    loose = (dist < KEY_DE * KEY_SOFT).astype(np.uint8)
    # Background candidates connected to the border.
    n, labels = cv2.connectedComponents(loose, connectivity=4)
    edge = np.unique(np.concatenate([labels[0], labels[-1], labels[:, 0], labels[:, -1]]))
    outside = np.isin(labels, edge[edge > 0]) & (loose > 0)
    alpha = np.clip((dist - KEY_DE) / (KEY_DE * (KEY_SOFT - 1)), 0, 1)
    alpha[~outside] = 1.0
    alpha = cv2.GaussianBlur(alpha.astype(np.float32), (3, 3), 0)
    return (alpha * 255 + 0.5).astype(np.uint8)



def add_keyed_parts(rgb: np.ndarray, rembg_alpha: np.ndarray, colour: np.ndarray) -> np.ndarray:
    """rembg's alpha with the colourful parts it dropped added back from the colour key. rembg's cut
    stays the base: the key alone would also cut away white parts of the subject that touch a white
    background (a pale crest, a white belly at the edge)."""
    import cv2

    keyed = key_out(rgb, colour).astype(np.float32)
    lab = cv2.cvtColor(rgb, cv2.COLOR_RGB2LAB).astype(np.float32)
    chroma = np.hypot(lab[..., 1] - 128, lab[..., 2] - 128)
    colourful = np.clip((chroma - ADD_MIN_CHROMA) / 10.0, 0, 1)
    colourful = cv2.GaussianBlur(colourful, (5, 5), 0)
    added = np.maximum(rembg_alpha.astype(np.float32), keyed * colourful)
    return (added + 0.5).astype(np.uint8)
