"""The photo's drawing (scales, fur, facets, armour lines) for the parts the photo does not show.

The six generated views paint the back of a creature in the right colours, but almost flat, so a model
that is richly drawn in front looks unfinished from behind. This takes the fine drawing from the parts
the photo does show and lays it over the plain parts, on top of the colours that are there:

1. The finished texture is seen from the photo's camera: where the photo was painted on, that picture is
   the example. Only its fine detail (lines, spots, highlights) is used, not its broad colours.
2. The model is seen from the sides, back and top. Each plain spot gets the piece of the example whose
   colours and shapes are most alike (image quilting, Efros and Freeman 2001), fitting its neighbours.
3. Those details are painted back onto the texture, only where the photo is not.

It does not know what the back of the creature looks like: it continues the photo's style there. Works
from colours and shapes alone, for any creature.
"""

from __future__ import annotations

from typing import Callable, Tuple

import numpy as np

import photo_bake

Log = Callable[[str], None]

RES = 1024            # size of the pictures the detail is moved in
MATCH = 512           # size at which pieces are compared
PIECE = 40            # side of a piece, at MATCH
STEP = 26             # distance between pieces, at MATCH (they overlap by PIECE - STEP)
BASE_BLUR = 9.0       # everything finer than this (pixels at RES) is detail, coarser is colour
SEEN = 0.55           # share of the photo in a texel from which on it is an example
COVER = 0.85          # share of a piece that must be example
FIT = 0.6             # how much fitting the neighbouring pieces counts against looking alike
REPEAT = 60.0         # cost of using the same place again (squared Lab difference)
RICH = 450.0          # how much a place with more or less drawing than usual for its colours is avoided (squared Lab)
ALIKE = 0.04          # share of the example that counts as having the same colours
NEAR = 12             # places this close (pixels at MATCH) count as the same
STRENGTH = 1.2
MAX_DETAIL = 0.14     # how much (of 0..1) a detail may add to a colour or take away: lines, not whole stripes
MIN_EXAMPLE = 0.01    # share of the picture the example must fill
# (elevation, azimuth relative to the photo's): around the back, then from above and below.
VIEWS = ((0, 180), (0, 120), (0, 240), (0, 60), (0, 300), (60, 180), (-50, 180))


def _low(img: np.ndarray, mask: np.ndarray, sigma: float) -> np.ndarray:
    """Blurred inside the mask only: the background does not bleed in."""
    import cv2

    w = cv2.GaussianBlur(mask.astype(np.float32), (0, 0), sigma)
    out = cv2.GaussianBlur(img * (mask[..., None] if img.ndim == 3 else mask), (0, 0), sigma)
    return out / np.maximum(w[..., None] if img.ndim == 3 else w, 1e-4)


def _spread(img: np.ndarray, mask: np.ndarray) -> np.ndarray:
    """Fills the outside with the colours of the nearest inside."""
    import cv2

    _, near = cv2.distanceTransformWithLabels((~mask).astype(np.uint8), cv2.DIST_L2, 3, labelType=cv2.DIST_LABEL_PIXEL)
    ids = np.zeros(near.max() + 1, np.int64)
    ys, xs = np.nonzero(mask)
    ids[near[ys, xs]] = ys * mask.shape[1] + xs
    return img.reshape(mask.size, -1)[ids[near]].reshape(img.shape)


def quilt(guide: np.ndarray, want: np.ndarray, example: np.ndarray, detail: np.ndarray, usable: np.ndarray) -> np.ndarray:
    """Detail for a picture: `guide` (Lab, coarse colours, MATCH size) where `want`; `example` is the
    coarse picture the `detail` (RES size) belongs to, `usable` where it may be taken from."""
    import cv2

    k = RES // MATCH
    # Only around what is usable: comparing is most of the work.
    rows, cols = np.nonzero(usable)
    top, left = min(rows.min(), MATCH - PIECE), min(cols.min(), MATCH - PIECE)
    bottom, right = max(rows.max() + 1, top + PIECE), max(cols.max() + 1, left + PIECE)
    example, usable = example[top:bottom, left:right], usable[top:bottom, left:right]
    detail = detail[top * k:bottom * k, left * k:right * k]
    grey = detail.mean(-1)
    small = cv2.resize(grey, (right - left, bottom - top), interpolation=cv2.INTER_AREA)
    ok = cv2.boxFilter(usable.astype(np.float32), -1, (PIECE, PIECE), anchor=(0, 0), borderType=cv2.BORDER_CONSTANT)
    ok = ok[:bottom - top - PIECE + 1, :right - left - PIECE + 1] >= COVER
    if not ok.any():
        return np.zeros((RES, RES, 3), np.float32)
    # How much is drawn in every place, 0..1.
    rich = np.sqrt(np.maximum(cv2.boxFilter(small ** 2, -1, (PIECE, PIECE), anchor=(0, 0), borderType=cv2.BORDER_CONSTANT), 0))
    rich = rich[:bottom - top - PIECE + 1, :right - left - PIECE + 1]
    rich /= max(1e-6, float(np.median(rich[ok])))
    used = np.zeros(ok.shape, np.float32)
    many = max(1, int(ALIKE * ok.sum()))
    total = np.zeros((RES, RES, 3), np.float32)
    weight = np.full((RES, RES, 1), 1e-6, np.float32)
    laid = np.zeros((MATCH, MATCH), np.float32)
    done = np.zeros((MATCH, MATCH), np.float32)
    ramp = np.minimum(np.arange(PIECE * k) + 0.5, PIECE * k - np.arange(PIECE * k) - 0.5) / (PIECE * k - STEP * k)
    window = np.clip(np.minimum.outer(ramp, ramp), 0.02, 1).astype(np.float32)[..., None] ** 2
    example = example.astype(np.float32)
    ys, xs = np.nonzero(want)
    for y in range(max(0, ys.min() - PIECE // 2), min(MATCH - PIECE, ys.max()) + 1, STEP):
        for x in range(max(0, xs.min() - PIECE // 2), min(MATCH - PIECE, xs.max()) + 1, STEP):
            if not want[y:y + PIECE, x:x + PIECE].any():
                continue
            piece = guide[y:y + PIECE, x:x + PIECE].astype(np.float32)
            cost = cv2.matchTemplate(example, piece, cv2.TM_SQDIFF) / PIECE ** 2
            # As much drawing as is usual where the photo has these colours: a smooth cap stays smooth.
            alike = cost[ok]
            usual = float(np.quantile(rich[ok][np.argpartition(alike, many - 1)[:many]], 0.7))
            cost = cost + RICH * np.minimum(np.abs(rich - usual), 1)
            before = done[y:y + PIECE, x:x + PIECE]
            if before.any():
                # Lines run on into the piece next to it.
                fit = cv2.matchTemplate(small, laid[y:y + PIECE, x:x + PIECE], cv2.TM_SQDIFF, mask=before)
                cost += FIT * 1e4 * np.maximum(fit, 0) / max(1.0, float(before.sum())) * 4
            cost = np.where(ok, cost + used, np.inf)
            v, u = np.unravel_index(int(np.argmin(cost)), cost.shape)
            used[max(0, v - NEAR):v + NEAR + 1, max(0, u - NEAR):u + NEAR + 1] += REPEAT
            Y, X, V, U, P = y * k, x * k, v * k, u * k, PIECE * k
            total[Y:Y + P, X:X + P] += detail[V:V + P, U:U + P] * window
            weight[Y:Y + P, X:X + P] += window
            area = total[Y:Y + P, X:X + P] / weight[Y:Y + P, X:X + P]
            laid[y:y + PIECE, x:x + PIECE] = cv2.resize(area.mean(-1), (PIECE, PIECE), interpolation=cv2.INTER_AREA)
            done[y:y + PIECE, x:x + PIECE] = 1
    return total / weight


def add_detail(render, texture: np.ndarray, share: np.ndarray, elev: float, azim: float, lens: float,
               log: Log = lambda _: None) -> np.ndarray:
    """`texture` (T x T x 3, uint8) with the photo's detail also where the photo (`share`, T x T, 0..1)
    is not. `elev`, `azim`, `lens`: the photo's camera."""
    import cv2
    import torch

    device = render.vtx_pos.device
    tex = torch.tensor(texture[..., :3].copy(), device=device).float() / 255
    seen = torch.tensor(np.ascontiguousarray(share), device=device).float()[..., None].expand(-1, -1, 3).contiguous()

    def view(e: float, a: float, l: float) -> Tuple[np.ndarray, np.ndarray, np.ndarray]:
        color = photo_bake.render_texture(render, tex, e, a, RES, l)
        photo = photo_bake.render_texture(render, seen, e, a, RES, l)[..., 0]
        return color, photo, photo_bake.silhouette(render, e, a, RES, l)

    def coarse(color: np.ndarray, inside: np.ndarray) -> np.ndarray:
        low = np.clip(_low(color, inside, BASE_BLUR), 0, 1).astype(np.float32)
        lab = cv2.cvtColor(_spread(low, inside), cv2.COLOR_RGB2LAB)
        return cv2.resize(lab, (MATCH, MATCH), interpolation=cv2.INTER_AREA)

    color, photo, inside = view(elev, azim, lens)
    usable = inside & (photo > SEEN)
    if usable.mean() < MIN_EXAMPLE:
        log("the photo shows too little to take detail from")
        return texture
    detail = color - _low(color, inside, BASE_BLUR)
    detail = (MAX_DETAIL * np.tanh(detail / MAX_DETAIL)).astype(np.float32)
    # Outlines (a wing in front of the body) are shape, not drawing.
    edge = cv2.erode(inside.astype(np.uint8), np.ones((9, 9), np.uint8)) > 0
    usable &= edge
    detail *= edge[..., None]
    example = coarse(color, inside)
    small_ok = cv2.resize(usable.astype(np.float32), (MATCH, MATCH), interpolation=cv2.INTER_AREA) > 0.5

    total = torch.zeros_like(tex)
    weight = torch.zeros_like(tex[..., :1]) + 1e-6
    for de, da in VIEWS:
        a = (azim + da) % 360
        c, p, ins = view(de, a, 0.0)
        want = ins & (p < 0.5)
        if want.mean() < 0.002:
            continue
        small_want = cv2.resize(want.astype(np.float32), (MATCH, MATCH), interpolation=cv2.INTER_AREA) > 0.2
        if not small_want.any():
            continue
        made = quilt(coarse(c, ins), small_want, example, detail, small_ok)
        back, cos, _ = photo_bake.back_project(render, made, de, a)
        w = torch.clamp(cos, min=0) ** 6  # nearly one view per spot: two different drawings mixed are a blur
        total += back * w
        weight += w
    add = (total / weight).cpu().numpy()
    fade = np.clip(1 - share * 1.6, 0, 1)
    out = texture[..., :3].astype(np.float32) / 255
    # Dark parts take a little less: a line drawn for a lighter part would glow there.
    room = np.clip(out.mean(-1, keepdims=True) / 0.3, 0.6, 1)
    out = out + STRENGTH * fade[..., None] * room * add
    log(f"photo detail on the {float((fade > 0.5).mean()):.0%} of the texture the photo does not show")
    return (np.clip(out, 0, 1) * 255 + 0.5).astype(np.uint8)
