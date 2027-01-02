"""
Texture baking that keeps the user's photo, for Creature Auto Rigger.

Tencent's texture step (Hunyuan3DPaintPipeline) never puts the photo itself on the model: it paints
six new views at 512 x 512 from a light-removed copy of the photo and blends those. The texture then
loses detail (eyes, markings) and colours drift (pink turns purple). This module replaces the
blending step:

  1. the six generated views are baked exactly as Tencent bakes them (same cameras, weights, cos^4);
  2. the camera the photo was taken from is found: the shape model turns the subject to face
     forward, so a three-quarter photo matches the model seen from the side and a little above.
     Views around the model are compared with the photo's outline, and the best match is lined up
     (scale and shift);
  3. small local offsets (an eye or a spike a few pixels off) are corrected with optical flow
     against the generated texture seen from that camera;
  4. the generated colours are matched to the photo where both see the model (a 3x3 colour
     transform, held close to "no change", then per-colour corrections from a small palette), which
     fixes the drift on the parts the photo does not show;
  5. the photo is projected from its camera with a high weight, fading out where the surface turns
     away from it, so what the photo shows keeps the photo's own detail.

How much of this is used depends on how well the shape matches the photo: with an outline overlap of
at least MIN_OVERLAP everything; from MIN_OVERLAP_COLOR only the colour match (step 4); below that
Tencent's result. Even when projected, the photo fades out wherever it disagrees with the
colour-matched model (the shape differs there), so a mismatched spike does not paint the body.
"""
from __future__ import annotations

from contextlib import contextmanager
from typing import Any, Callable, Dict, List, Optional, Tuple

import numpy as np

# The photo's weight against the generated front view (Tencent's weights: front 1, back 0.5, sides 0.1).
PHOTO_WEIGHT = 8.0
# The photo fades out between these cosines of the angle between surface and camera (60 and 35 degrees).
PHOTO_FADE = (0.5, 0.82)
# Longest local correction by optical flow, as a fraction of the view (3 % = 15 px at 512).
MAX_FLOW = 0.03
# Outline overlap (intersection over union) needed to project the photo, and to use it for colour
# matching only (the colour match works on medians, so a looser fit is enough).
MIN_OVERLAP = 0.70
MIN_OVERLAP_COLOR = 0.60
# Where the photo and the colour-matched model disagree by more than these colour differences (Lab
# Delta E, compared slightly blurred) the photo fades out: there the shape does not match the photo
# (a spike of the photo falls on the body of the model), and the model's own colours are kept.
AGREE_DE = (20.0, 45.0)
# Below this share the projected photo is not trusted at all (agreement after the colour match).
MIN_AGREEMENT = 0.7
# Above this mean colour difference (0..1 RGB) between the photo and the generated texture where both
# see the model, they do not show the same parts: the photo is not used. A photo full of contrast
# (glowing crystals on dark scales) differs more even where it matches, so the limit is at least this
# share of the photo's own contrast (its mean difference from its mean colour). Measured: the right
# view reaches 0.57-0.71 of it, a wrong side or another creature 0.73-1.0 (and those already fail
# MIN_LIKENESS: 0.40 at most, against 0.60 and more).
MAX_COLOR_ERROR = 0.10
MAX_COLOR_ERROR_SHARE = 0.78
# Camera choice by colours (photo_likeness, a colour correlation); below MIN_LIKENESS
# the photo is not used (the camera is not certain, and the wrong one paints the wrong parts).
QUICK_MIN_OVERLAP = 0.5  # quick (box) outline fit below which a view's colours are not compared
MIN_LIKENESS = 0.50
# A per-colour correction larger than this (Lab Delta E) is shrunk to it: a texture should be
# corrected towards the photo, never repainted by a bad match.
MAX_COLOR_SHIFT = 25.0
# How strongly the colour transform is held to "no change" (relative to the number of texels).
COLOR_HOLD = 0.01
# How much of the cut-out's edge is not used, as a fraction of the subject's size.
EDGE_TRIM = 0.015
# Per-colour correction: how many colour groups, and how far (Lab units) a group's correction reaches.
PALETTE_SIZE = 8
PALETTE_REACH = 12.0
# Cameras tried for the photo: all around at these heights (degrees; positive looks down on the model).
SEARCH_ELEVS = (-10, 0, 10, 20, 30)
SEARCH_AZIM_STEP = 10
FIT = 256  # size at which outlines are compared
# Perspectives tried for the photo (_camera: the model's radius over the camera's distance), the step
# they are refined by, and what perspective must gain to be used: a red dragon drawn from close by went
# from an overlap of 0.67 to 0.80 with 0.35, creatures drawn flat fit best at 0.
LENSES = (0.2, 0.4)
LENS_STEP = 0.05
MAX_LENS = 0.6
LENS_COST = 0.02

# Entry of bake()'s info with how much of each texel comes from the photo (T x T x 1 torch, 0..1), for
# clean_texture. Not a number: take it out before the info is passed on.
PHOTO_SHARE = "_photo_share"
# A side or back picture is looked for this many degrees around where it should be (the shape can be
# turned a little: its front picture was not taken exactly from the front).
AROUND = 40.0

Log = Callable[[str], None]


@contextmanager
def _camera(render, elev: float, azim: float, lens: float):
    """The renderer with the photo's perspective for one view. `lens` is how close the camera is: the
    model's radius over its distance; 0 is Tencent's flat camera (no perspective). The picture is
    framed so that the whole model is in it."""
    if lens <= 0:
        yield
        return
    from hy3dgen.texgen.differentiable_renderer.camera_utils import (get_mv_matrix,
                                                                      get_perspective_projection_matrix)

    flat = render.camera_proj_mat, render.camera_distance
    points = render.vtx_pos[:, :3].cpu().numpy()
    radius = float(np.linalg.norm(points, axis=1).max())
    distance = radius / min(lens, 0.8)
    mv = get_mv_matrix(elev=elev, azim=azim, camera_distance=distance, center=None)
    seen = points @ mv[:3, :3].T + mv[:3, 3]
    slope = 1.04 * float((np.abs(seen[:, :2]) / -seen[:, 2:]).max())
    render.camera_distance = distance
    render.camera_proj_mat = get_perspective_projection_matrix(
        2 * np.degrees(np.arctan(slope)), 1.0, 0.9 * (distance - radius), distance + 1.1 * radius)
    try:
        yield
    finally:
        render.camera_proj_mat, render.camera_distance = flat


def back_project(render, image, elev: float, azim: float, lens: float = 0.0):
    """MeshRender.back_project with the photo's perspective."""
    with _camera(render, elev, azim, lens):
        return render.back_project(image, elev, azim)


def silhouette(render, elev: float, azim: float, res: int, lens: float = 0.0) -> np.ndarray:
    """Which pixels of view (elev, azim) the model covers, in the same frame back_project uses."""
    with _camera(render, elev, azim, lens):
        _, pos_clip = render.get_pos_from_mvp(elev, azim, None, None)
    rast, _ = render.raster_rasterize(pos_clip, render.pos_idx, resolution=[res, res])
    return (rast[0, ..., -1] > 0).cpu().numpy()


def render_texture(render, texture, elev: float, azim: float, res: int, lens: float = 0.0) -> np.ndarray:
    """The model with `texture` (T x T x 3 torch) seen from (elev, azim): res x res x 3, 0..1, black
    background. Samples the texture the way back_project writes it (row = v, column = u).
    (MeshRender.render does not work with the custom rasterizer in this Hunyuan3D-2 version.)"""
    import torch
    import torch.nn.functional as F

    with _camera(render, elev, azim, lens):
        _, pos_clip = render.get_pos_from_mvp(elev, azim, None, None)
    rast, _ = render.raster_rasterize(pos_clip, render.pos_idx, resolution=[res, res])
    uv, _ = render.raster_interpolate(render.vtx_uv[None, ...], rast, render.uv_idx)
    grid = uv[..., :2].reshape(1, res, res, 2) * 2 - 1
    tex = texture.permute(2, 0, 1)[None].to(grid.dtype)
    image = F.grid_sample(tex, grid, mode="bilinear", align_corners=True)[0].permute(1, 2, 0)
    visible = (rast[0, ..., -1:] > 0).to(image.dtype)
    return (image * visible).cpu().numpy().astype(np.float32)


def _bbox(mask: np.ndarray) -> Tuple[float, float, float, float]:
    ys, xs = np.nonzero(mask)
    return float(ys.min()), float(ys.max() + 1), float(xs.min()), float(xs.max() + 1)


def _photo_to_view(scale: float, cy_p: float, cx_p: float, cy_v: float, cx_v: float) -> np.ndarray:
    """2x3 affine matrix taking photo pixels to view pixels: v = c_v + scale * (p - c_p)."""
    return np.array([[scale, 0.0, cx_v - scale * cx_p], [0.0, scale, cy_v - scale * cy_p]], dtype=np.float64)


def _overlap(alpha: np.ndarray, sil: np.ndarray, m: np.ndarray) -> float:
    import cv2

    warped = cv2.warpAffine(alpha, m, (sil.shape[1], sil.shape[0]), flags=cv2.INTER_LINEAR) > 0.5
    union = np.logical_or(warped, sil).sum()
    return float(np.logical_and(warped, sil).sum() / union) if union else 0.0


def _bbox_fit(alpha: np.ndarray, sil: np.ndarray):
    py0, py1, px0, px1 = _bbox(alpha > 0.5)
    vy0, vy1, vx0, vx1 = _bbox(sil)
    scale = 0.5 * ((vy1 - vy0) / (py1 - py0) + (vx1 - vx0) / (px1 - px0))
    return scale, ((py0 + py1) / 2, (px0 + px1) / 2), ((vy0 + vy1) / 2, (vx0 + vx1) / 2)


def fit_photo(alpha: np.ndarray, sil: np.ndarray) -> Tuple[float, np.ndarray]:
    """Best uniform scale and shift of the photo's coverage (H x W, 0..1) onto a silhouette (bool):
    from the two bounding boxes, then the best overlap within scale +-8 % and shift +-4 %, then a
    finer pass. Returns the overlap (intersection over union) and the 2x3 photo-to-view matrix."""
    import cv2

    size = sil.shape[0]
    scale0, cp, cv = _bbox_fit(alpha, sil)
    # Hundreds of small shifts are tried: whole numbers, and half the size in the first pass.
    photo, model = (np.clip(alpha, 0, 1) * 255).astype(np.uint8), sil.astype(np.uint8) * 255
    halves = [cv2.resize(x, (x.shape[1] // 2, x.shape[0] // 2), interpolation=cv2.INTER_AREA) for x in (photo, model)]

    def overlap(shrunk: bool, s: float, dy: float, dx: float) -> float:
        a, b = halves if shrunk else (photo, model)
        b = cv2.threshold(b, 127, 255, cv2.THRESH_BINARY)[1]
        m = _photo_to_view(s, cp[0], cp[1], cv[0] + dy, cv[1] + dx)
        if shrunk:  # pixel centres: x_half = (x - 0.5) / 2
            m[:, 2] = (m[:, 2] + 0.5 * m[:, :2].sum(1) - 0.5) / 2
        a = cv2.threshold(cv2.warpAffine(a, m, (b.shape[1], b.shape[0]), flags=cv2.INTER_LINEAR), 127, 255, cv2.THRESH_BINARY)[1]
        union = cv2.countNonZero(cv2.bitwise_or(a, b))
        return cv2.countNonZero(cv2.bitwise_and(a, b)) / union if union else 0.0

    best = (0.0, scale0, 0.0, 0.0)
    for span_s, span_t, steps, shrunk in ((0.08, 0.04 * size, 4, True), (0.02, 0.008 * size, 2, False)):
        _, s_c, dy_c, dx_c = best
        best = (overlap(shrunk, s_c, dy_c, dx_c), s_c, dy_c, dx_c)
        for s in np.linspace(s_c * (1 - span_s), s_c * (1 + span_s), 2 * steps + 1):
            for dy in np.linspace(dy_c - span_t, dy_c + span_t, 2 * steps + 1):
                for dx in np.linspace(dx_c - span_t, dx_c + span_t, 2 * steps + 1):
                    o = overlap(shrunk, s, dy, dx)
                    if o > best[0]:
                        best = (o, s, dy, dx)
    iou, s, dy, dx = best
    return iou, _photo_to_view(s, cp[0], cp[1], cv[0] + dy, cv[1] + dx)


def warp_photo(rgba: np.ndarray, m: np.ndarray, fit_size: int, res: int) -> Tuple[np.ndarray, np.ndarray]:
    """The photo's colours (res x res x 3, 0..1) and coverage (res x res) in the view's frame, from a
    matrix found at fit_size."""
    import cv2

    m = m * (res / fit_size)
    rgb = cv2.warpAffine(rgba[..., :3].astype(np.float32) / 255.0, m, (res, res), flags=cv2.INTER_LINEAR)
    cover = cv2.warpAffine(rgba[..., 3].astype(np.float32) / 255.0, m, (res, res), flags=cv2.INTER_LINEAR)
    return rgb, cover


def _photo_alpha(rgba: np.ndarray) -> Tuple[np.ndarray, float]:
    """The photo's coverage, shrunk so its longer side is about FIT pixels (fitting is done small),
    and the factor it was shrunk by (1 for a photo that is already small)."""
    import cv2

    alpha = rgba[..., 3].astype(np.float32) / 255.0
    k = min(1.0, FIT / max(alpha.shape))  # a photo smaller than FIT is used as it is (k = 1)
    if k < 1:
        alpha = cv2.resize(alpha, (max(1, round(alpha.shape[1] * k)), max(1, round(alpha.shape[0] * k))),
                           interpolation=cv2.INTER_AREA)
    return alpha, k


def align_photo(rgba: np.ndarray, sil: np.ndarray) -> Tuple[np.ndarray, np.ndarray, float]:
    """Lines the photo (H x W x 4, uint8, transparent background) up with one silhouette (R x R bool).
    Returns the photo's colours and coverage in the view's frame and the overlap reached."""
    import cv2

    res = sil.shape[0]
    alpha, k = _photo_alpha(rgba)
    if (alpha > 0.5).sum() < 16 or sil.sum() < 16:
        return np.zeros((res, res, 3), np.float32), np.zeros((res, res), np.float32), 0.0
    small = cv2.resize(sil.astype(np.float32), (FIT, FIT), interpolation=cv2.INTER_AREA) > 0.5
    iou, m = fit_photo(alpha, small)
    m = m @ np.array([[k, 0, 0], [0, k, 0], [0, 0, 1]])  # from full-size photo pixels
    rgb, cover = warp_photo(rgba, m, FIT, res)
    return rgb, cover, iou


def photo_likeness(rgba: np.ndarray, m: np.ndarray, reference: np.ndarray) -> float:
    """How much the photo, placed by `m` (photo-to-view at FIT size, full-size photo pixels), looks like
    `reference` (the generated texture seen from the same camera, R x R x 3): the correlation of their
    slightly blurred colours over the photo, averaged over Lab lightness and the two colour axes, so
    an overall tint, brightness or saturation does not count. An outline alone cannot tell a
    symmetric creature's front from its back, or left from right; where the crest, belly and face are
    can. 1 is a perfect match; the wrong side of a creature scores about 0.5 or less."""
    import cv2

    res = reference.shape[0]
    rgb, cover = warp_photo(rgba, m, FIT, res)
    inside = (cover > 0.5) & (reference.sum(-1) > 0)
    if inside.sum() < 64:
        return 0.0
    blur = lambda x: cv2.GaussianBlur(x, (0, 0), res / 128)
    p, q = _lab(blur(rgb)[inside]), _lab(blur(reference)[inside])
    corr = []
    for c in range(3):
        sp, sq = p[:, c].std(), q[:, c].std()
        corr.append(0.0 if sp < 1e-3 or sq < 1e-3 else float(np.mean((p[:, c] - p[:, c].mean()) * (q[:, c] - q[:, c].mean())) / (sp * sq)))
    return max(0.0, float(np.mean(corr)))


def find_photo_view(render, rgba: np.ndarray, log: Log = lambda _: None,
                    texture=None, around: Optional[float] = None) -> Tuple[float, float, float, np.ndarray, float, float]:
    """The camera (elevation, azimuth) from which the model looks like the photo.

    Every SEARCH_AZIM_STEP degrees at each SEARCH_ELEVS height with a quick box fit of the outline;
    with `texture` (the generated texture) every view whose outline roughly fits is also compared in
    colour (an outline cannot tell a symmetric creature's front-left from its back-left). The best
    views and their front/back and mirror twins get a full outline fit, the colours decide among
    those whose outline fits well enough to place the photo (MIN_OVERLAP_COLOR), and 5-degree steps
    refine around the winner, together with the perspective: drawings of creatures often have a big near
    foot and a small far one, which a flat view of the model cannot line up with.
    `around`: the azimuth is roughly known (a side or back picture); only views within AROUND degrees of
    it count, twins do not. Returns elev, azim,
    overlap, the photo-to-view matrix (at FIT size, for the full-size photo), the likeness
    (photo_likeness; 1.0 without a texture) and the lens (_camera; 0 = flat)."""
    alpha, k = _photo_alpha(rgba)
    if (alpha > 0.5).sum() < 16:
        return 0.0, 0.0, 0.0, np.eye(3)[:2], 0.0, 0.0
    to_full = np.array([[k, 0, 0], [0, k, 0], [0, 0, 1]])
    View = Tuple[float, float, float]
    fits: Dict[View, Tuple[float, np.ndarray]] = {}
    likes: Dict[View, float] = {}
    refs: Dict[View, np.ndarray] = {}

    def wrap(a: float) -> float:
        return float((a + 180) % 360 - 180)

    def near_enough(azim: float) -> bool:
        return around is None or abs(wrap(azim - around)) <= AROUND

    def view(elev: float, azim: float, lens: float = 0.0) -> View:
        return float(elev), wrap(azim), round(float(lens), 2)

    def reference(key: View) -> np.ndarray:
        if key not in refs:
            refs[key] = render_texture(render, texture, key[0], key[1], FIT, key[2])
        return refs[key]

    def full(key: View) -> Tuple[float, np.ndarray]:
        if key not in fits:
            fits[key] = fit_photo(alpha, silhouette(render, key[0], key[1], FIT, key[2]))
        return fits[key]

    def like(key: View) -> float:
        if texture is None:
            return 1.0
        if key not in likes:
            likes[key] = photo_likeness(rgba, full(key)[1] @ to_full, reference(key))
        return likes[key]

    def score(key: View) -> float:
        iou = full(key)[0]
        if texture is None:
            return iou - LENS_COST * key[2]
        if iou < MIN_OVERLAP_COLOR:  # not good enough to place the photo
            return iou - 1
        if around is not None:  # the side is known, and the generated colours there are only a guess
            return iou + 0.25 * like(key) - LENS_COST * key[2]
        return like(key) + 0.25 * iou - LENS_COST * key[2]  # mostly the colours decide

    # 1. Every view, with a quick box fit of the outline; with a texture the colours are compared
    #    too, so the right side wins even where another view's outline happens to fit better (the
    #    shape on another computer can differ a little, and a creature is nearly symmetric).
    quick: List[Tuple[float, float, float]] = []
    for elev in SEARCH_ELEVS:
        for azim in range(-180, 180, SEARCH_AZIM_STEP):
            key = view(elev, azim)
            if not near_enough(azim):
                continue
            sil = silhouette(render, elev, azim, FIT)
            if sil.sum() < 16:
                continue
            s, cp, cv = _bbox_fit(alpha, sil)
            m = _photo_to_view(s, cp[0], cp[1], cv[0], cv[1])
            iou = _overlap(alpha, sil, m)
            rank = iou
            if texture is not None and around is None and iou >= QUICK_MIN_OVERLAP:
                rank = photo_likeness(rgba, m @ to_full, reference(key)) + 0.25 * iou
            quick.append((rank, elev, azim))
    quick.sort(reverse=True)
    # 2. Full outline fit for the best and for their front/back and mirror twins.
    for _, elev, azim in quick[:6]:
        for a in (azim, 180 - azim, -azim, azim + 180):
            if near_enough(a):
                full(view(elev, a))
    # 3. Perspective: the most promising views again with nearer cameras, then steps around the best.
    for key in sorted(fits, key=score, reverse=True)[:4]:
        for lens in LENSES:
            full(view(key[0], key[1], lens))
    best = max(fits, key=score)
    for _ in range(4):
        e, a, z = best
        for de in (-5, 0, 5):
            for da in (-5, 0, 5):
                for dz in (-LENS_STEP, 0, LENS_STEP):
                    if abs(e + de) <= 45 and near_enough(a + da) and 0 <= round(z + dz, 2) <= MAX_LENS:
                        full(view(e + de, a + da, z + dz))
        near = [k for k in fits if abs(k[0] - e) <= 5 and abs(wrap(k[1] - a)) <= 5]
        step = max(near, key=score)
        if step == best:
            break
        best = step
    elev, azim, lens = best
    iou, m = fits[best]
    likeness = like(best)
    log(f"photo camera: elevation {elev:g}, azimuth {azim:g}, perspective {lens:g} (outline overlap {iou:.2f}, colour match "
        f"{likeness:.2f}" + ("" if texture is not None else ", no texture to compare") + ")")
    return elev, azim, iou, m @ to_full, likeness, lens


def refine_with_flow(rgb: np.ndarray, cover: np.ndarray, reference: np.ndarray,
                     max_shift: float = MAX_FLOW) -> Tuple[np.ndarray, np.ndarray, float]:
    """Fixes small local offsets left after lining up (a beak or an eye a few pixels off): the
    reference (the generated texture seen from the photo's camera) fits the model exactly, so the
    optical flow from it to the photo says where each surface point sits in the photo. Works at
    512 x 512; shifts longer than max_shift (a fraction of the view) are cut short. Returns the photo
    and its coverage warped onto the model, and the median shift in pixels of the view."""
    import cv2

    res = rgb.shape[0]
    work = 512
    small_rgb = cv2.resize(rgb, (work, work), interpolation=cv2.INTER_AREA)
    small_cover = cv2.resize(cover, (work, work), interpolation=cv2.INTER_AREA)[..., None]
    view = cv2.resize(reference.astype(np.float32), (work, work), interpolation=cv2.INTER_AREA)
    # Outside the photo, show the reference itself so the outline does not pull the flow.
    photo = small_rgb * small_cover + view * (1 - small_cover)
    gray = lambda im: cv2.cvtColor((np.clip(im, 0, 1) * 255).astype(np.uint8), cv2.COLOR_RGB2GRAY)
    dis = cv2.DISOpticalFlow_create(cv2.DISOPTICAL_FLOW_PRESET_MEDIUM)
    flow = dis.calc(gray(view), gray(photo), None)  # reference(p) ~ photo(p + flow(p))
    length = np.linalg.norm(flow, axis=-1, keepdims=True)
    limit = max_shift * work
    flow = flow * np.minimum(1.0, limit / np.maximum(length, 1e-6))
    flow = cv2.resize(flow, (res, res), interpolation=cv2.INTER_LINEAR) * (res / work)
    ys, xs = np.mgrid[0:res, 0:res].astype(np.float32)
    map_x, map_y = xs + flow[..., 0], ys + flow[..., 1]
    warped_rgb = cv2.remap(rgb, map_x, map_y, cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT, borderValue=0)
    warped_cover = cv2.remap(cover, map_x, map_y, cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT, borderValue=0)
    return warped_rgb, warped_cover, float(np.median(np.linalg.norm(flow, axis=-1)))


def fit_color_transform(src: np.ndarray, dst: np.ndarray, hold: float = COLOR_HOLD) -> Tuple[np.ndarray, np.ndarray]:
    """dst ~ src @ A.T + b over matching colours (N x 3, 0..1), held towards A = I, b = 0 by `hold`
    (ridge regression), refitted once without the 10 % worst matches (parts that differ in shape)."""
    n = len(src)
    keep = np.ones(n, bool)
    a, b = np.eye(3), np.zeros(3)
    for _ in range(2):
        x = np.concatenate([src[keep], np.ones((keep.sum(), 1))], axis=1)
        lam = hold * keep.sum()
        reg = lam * np.eye(4)
        w0 = np.concatenate([np.eye(3), np.zeros((1, 3))], axis=0)  # 4 x 3: identity, no offset
        w = np.linalg.solve(x.T @ x + reg, x.T @ dst[keep] + reg @ w0)
        a, b = w[:3].T, w[3]
        err = np.linalg.norm(src @ a.T + b - dst, axis=1)
        keep = err <= np.quantile(err, 0.9)
    return a, b


def _lab(rgb: np.ndarray) -> np.ndarray:
    import cv2

    return cv2.cvtColor(np.clip(rgb, 0, 1).astype(np.float32).reshape(-1, 1, 3), cv2.COLOR_RGB2LAB).reshape(-1, 3)


def _rgb(lab: np.ndarray) -> np.ndarray:
    import cv2

    return np.clip(cv2.cvtColor(lab.astype(np.float32).reshape(-1, 1, 3), cv2.COLOR_LAB2RGB).reshape(-1, 3), 0, 1)


def fit_palette(src: np.ndarray, dst: np.ndarray, k: int = PALETTE_SIZE) -> Tuple[np.ndarray, np.ndarray]:
    """Per-colour corrections, for drift a single transform cannot undo (purple spikes on a green body
    that should be pink): the generated colours (N x 3, 0..1) are grouped into k colours (k-means in
    Lab), and each group gets the median Lab difference to the photo. Small groups are trusted less.
    Returns the group colours and their corrections (k x 3 each, Lab)."""
    import cv2

    s_lab, d_lab = _lab(src), _lab(dst)
    k = max(1, min(k, len(src) // 50))
    criteria = (cv2.TERM_CRITERIA_EPS + cv2.TERM_CRITERIA_MAX_ITER, 30, 0.5)
    cv2.setRNGSeed(0)
    _, labels, centers = cv2.kmeans(s_lab.astype(np.float32), k, None, criteria, 3, cv2.KMEANS_PP_CENTERS)
    labels = labels.ravel()
    offsets = np.zeros_like(centers)
    for i in range(k):
        members = labels == i
        n = int(members.sum())
        if n:
            offsets[i] = np.median(d_lab[members] - s_lab[members], axis=0) * (n / (n + 200.0))
    return centers, offsets


def apply_palette(colors: np.ndarray, centers: np.ndarray, offsets: np.ndarray,
                  reach: float = PALETTE_REACH) -> np.ndarray:
    """Moves each colour (M x 3, 0..1) by the corrections of the group colours near it (Gaussian in Lab,
    `reach` units wide). Colours far from every group (not seen in the photo) stay as they are."""
    lab = _lab(colors)
    out = lab.copy()
    for start in range(0, len(lab), 1 << 20):  # in chunks: 2048 x 2048 textures have 4 million texels
        part = lab[start:start + (1 << 20)]
        d2 = ((part[:, None, :] - centers[None]) ** 2).sum(-1)
        w = np.exp(-d2 / (2 * reach ** 2))
        out[start:start + len(part)] = part + (w @ offsets) / np.maximum(w.sum(1, keepdims=True), 1.0)
    return _rgb(out)


def bake(render, views, elevs, azims, weights, exp: float, photo_rgba: Optional[np.ndarray],
         log: Log = lambda _: None) -> Tuple["object", "object", Dict[str, float]]:
    """Bakes the generated views (PIL images at the render size) and, when it lines up, the photo.
    Returns the texture (T x T x 3 torch, 0..1), the painted mask (T x T x 1 bool) and some numbers
    for the log."""
    import cv2
    import torch

    info: Dict[str, float] = {}
    tex_sum = None
    weight_sum = None
    for view, elev, azim, weight in zip(views, elevs, azims, weights):
        tex, cos, _ = render.back_project(view, elev, azim)
        w = weight * cos ** exp
        if weight_sum is not None:  # Tencent's rule: skip a view that adds (almost) nothing new
            seen = (w > 0).sum()
            if seen == 0 or ((w > 0) & (weight_sum > 0)).sum() / seen > 0.99:
                continue
        tex_sum = tex * w if tex_sum is None else tex_sum + tex * w
        weight_sum = w if weight_sum is None else weight_sum + w
    generated = tex_sum / torch.clamp(weight_sum, min=1e-8)
    if photo_rgba is None:
        return generated, weight_sum > 1e-8, info
    return add_photo(render, generated, weight_sum, photo_rgba, log)


def add_photo(render, generated, weight_sum, photo_rgba: np.ndarray,
              log: Log = lambda _: None) -> Tuple["object", "object", Dict[str, Any]]:
    """Steps 2-5 of bake(): finds the photo's camera, colour-matches `generated` (T x T x 3) to the
    photo and projects the photo where it is trusted. `weight_sum` (T x T x 1) is how strongly the
    generated views painted each texel."""
    import cv2
    import torch

    info: Dict[str, Any] = {}
    res = render.default_resolution[0]
    original = generated
    p_elev, p_azim, iou, m, likeness, lens = find_photo_view(render, photo_rgba, log, texture=generated)
    info.update(overlap=round(iou, 3), elevation=p_elev, azimuth=p_azim, likeness=round(likeness, 3),
                perspective=lens)

    def unused(why: str):
        info["used"] = "no"
        info["reason"] = why
        log(f"photo not used: {why}; keeping the texture painted from the generated views")
        return original, weight_sum > 1e-8, info

    if iou < MIN_OVERLAP_COLOR:
        return unused(f"outline overlap {iou:.2f} < {MIN_OVERLAP_COLOR}, the shape differs too much from the photo")
    if likeness < MIN_LIKENESS:
        return unused(f"no view of the model looks like the photo (best colour match {likeness:.2f} of 1), "
                      "so where the photo belongs is not certain")
    # Trim the cut-out's edge (about 1.5 % of the subject's size): it often keeps a halo of the old
    # background, which would be painted onto the model's outline.
    edge = photo_rgba.copy()
    ys, xs = np.nonzero(edge[..., 3] > 127)
    trim = max(2, int(EDGE_TRIM * max(ys.ptp() + 1, xs.ptp() + 1))) | 1
    edge[..., 3] = cv2.erode(edge[..., 3], np.ones((trim, trim), np.uint8))
    rgb, cover = warp_photo(edge, m, FIT, res)

    reference = render_texture(render, generated, p_elev, p_azim, res, lens)
    rgb, cover, shift = refine_with_flow(rgb, cover, reference)
    info["flow_px"] = round(shift, 2)

    # Keep away from the photo's outline, where its colours mix with the removed background.
    erode = max(3, res // 170) | 1
    cover = cv2.erode((cover > 0.5).astype(np.float32), np.ones((erode, erode), np.uint8))
    cover = cv2.GaussianBlur(cover, (erode, erode), 0)
    photo_tex, photo_cos, _ = back_project(render, rgb, p_elev, p_azim, lens)
    photo_cover, _, _ = back_project(render, cover[..., None], p_elev, p_azim, lens)
    # Full weight where the surface faces the camera, none from PHOTO_FADE[0] (about 60 degrees) on:
    # at grazing angles one photo pixel covers a long strip of surface and smears.
    facing = torch.clamp((photo_cos - PHOTO_FADE[0]) / (PHOTO_FADE[1] - PHOTO_FADE[0]), 0, 1)
    photo_w = PHOTO_WEIGHT * facing ** 2 * torch.clamp(photo_cover, 0, 1) ** 2

    # Colour match: where the photo is trusted and the generated views also painted.
    both = ((photo_w > 0.8 * PHOTO_WEIGHT) & (weight_sum > 1e-8))[..., 0]
    info["matched_texels"] = int(both.sum())
    if both.sum() > 500:
        src = generated[both].cpu().numpy().astype(np.float64)
        dst = photo_tex[both].cpu().numpy().astype(np.float64)
        before = float(np.abs(src - dst).mean())
        # 1. one colour transform for the whole texture (brightness, white balance) ...
        a, b = fit_color_transform(src, dst)
        fitted = float(np.abs(np.clip(src @ a.T + b, 0, 1) - dst).mean())
        if fitted >= before:
            a, b, fitted = np.eye(3), np.zeros(3), before
        info["color_error_fitted"] = round(fitted, 4)
        # 2. ... then per-colour corrections on top (purple spikes -> pink, without touching the greens).
        moved = np.clip(src @ a.T + b, 0, 1)
        centers, offsets = fit_palette(moved, dst)
        size = np.linalg.norm(offsets, axis=1, keepdims=True)
        offsets = offsets * np.minimum(1.0, MAX_COLOR_SHIFT / np.maximum(size, 1e-6))
        info["largest_color_shift"] = round(float(size.max()), 1)
        after = float(np.abs(apply_palette(moved, centers, offsets) - dst).mean())
        info["color_error_before"], info["color_error_after"] = round(before, 4), round(after, 4)
        # Judged after the overall colour fit: a more saturated or darker texture is still the same
        # parts; the wrong side is not, whatever the tint.
        contrast = float(np.abs(dst - dst.mean(0)).mean())
        info["photo_contrast"] = round(contrast, 4)
        if fitted > max(MAX_COLOR_ERROR, MAX_COLOR_ERROR_SHARE * contrast):
            return unused(f"the photo's colours differ too much from the model's ({fitted:.3f} after an "
                          "overall colour fit), so it does not show the parts it seems to")
        if after < before:
            painted = (weight_sum > 1e-8)[..., 0]
            colors = generated[painted].cpu().numpy().astype(np.float64)
            colors = apply_palette(np.clip(colors @ a.T + b, 0, 1), centers, offsets)
            generated = generated.clone()
            generated[painted] = torch.tensor(colors, dtype=generated.dtype, device=generated.device)
    # Where the shape does not match the photo, keep the (colour-matched) model's own colours.
    matched = render_texture(render, generated, p_elev, p_azim, res, lens)
    sigma = res / 160
    d_e = np.linalg.norm(_lab(cv2.GaussianBlur(rgb, (0, 0), sigma)) - _lab(cv2.GaussianBlur(matched, (0, 0), sigma)), axis=1)
    agree = np.clip(1 - (d_e.reshape(res, res) - AGREE_DE[0]) / (AGREE_DE[1] - AGREE_DE[0]), 0, 1).astype(np.float32)
    inside = cover > 0.5
    info["agreement"] = round(float(agree[inside].mean()) if inside.any() else 0.0, 3)
    if info["agreement"] < MIN_AGREEMENT:
        return unused(f"the photo agrees with the model on only {info['agreement']:.0%} of it")
    if iou < MIN_OVERLAP:
        info["used"] = "colours"
        log(f"photo overlap {iou:.2f} < {MIN_OVERLAP}: colours matched to the photo, photo not projected; "
            f"colour error {info.get('color_error_before', 0):.3f} -> {info.get('color_error_after', 0):.3f}")
        return generated, weight_sum > 1e-8, info

    photo_agree, _, _ = back_project(render, (cover * agree)[..., None], p_elev, p_azim, lens)
    photo_w = PHOTO_WEIGHT * facing ** 2 * torch.clamp(photo_agree, 0, 1) ** 2
    info["used"] = "projected"
    log(f"photo projected: overlap {iou:.2f}, agrees with the model on {info['agreement']:.0%} of it, colour error "
        f"{info.get('color_error_before', 0):.3f} -> {info.get('color_error_after', 0):.3f}")

    total = weight_sum + photo_w
    texture = (generated * weight_sum + photo_tex * photo_w) / torch.clamp(total, min=1e-8)
    info[PHOTO_SHARE] = photo_w / torch.clamp(total, min=1e-8)
    return texture, total > 1e-8, info


# Side and back pictures (add_views).
VIEW_MIN_OVERLAP = 0.70     # outline fit below which a picture is not painted on
VIEW_MIRRORED = 0.45        # what the front photo's mirrored colours count against a picture that really shows the spot
VIEW_FADE = (0.38, 0.75)    # as PHOTO_FADE: at a steeper slant a picture is smeared over the surface
VIEW_SHARPNESS = 6.0        # the picture that sees a spot best wins it; two drawings mixed are a blur
VIEW_COLOR_TEXELS = 3000    # texels both pictures see well, needed to match their colours
VIEW_MAX_GAIN = 1.2         # the most a picture is brightened (or darkened) for that
VIEW_MAX_TINT = 1.04        # ... and the most one colour channel may differ from the others
VIEW_CARRY_REACH = 0.12     # how far (share of the size) the pictures' colours are carried over to generated parts
VIEW_CARRY_COLOR = 9.0      # ... of a colour this close (Lab)
VIEW_CARRY_AGREE = (0.2, 0.15, 0.1, 0.07, 0.07)  # ... differences this far from the usual one around are markings, not tone
VIEW_CARRY_MAX = 0.3        # ... and the most a channel is changed
VIEW_RIM = (0.3, 1.0)       # how squarely a picture sees a spot: fully the rim below, not at all above
VIEW_RIM_DIFFER = 16.0      # colour difference (Lab) from which the rim shows another part than the model has there
VIEW_RIM_LEAD = 0.2         # the most the rim's colour is led over to what is beside it
VIEW_DIFFER = 18.0          # colour difference (Lab) from which two pictures show something else at a spot
VIEW_SAME_MARK = 0.05       # differing patches this close (share of the view) are two places of one marking
VIEW_STRETCH = 0.08         # a picture is moved at most this far (share of the view) to fit the model
VIEW_STIFF = (0.04, 0.025, 0.015)  # ... and neighbours within this distance move together, pass by pass
VIEW_GAP = 0.05             # depth step (share of the picture) around which a picture is not trusted


def add_views(render, texture, mask, share, pictures: Dict[str, Tuple[float, np.ndarray]], front: Tuple[float, float, float],
              log: Log = lambda _: None) -> Tuple["object", "object", "object", List[Dict[str, Any]]]:
    """Paints the extra pictures on: `pictures` is name -> (azimuth it should have, RGBA). `texture`,
    `mask`, `share` (T x T x 3, x 1, x 1) come from bake() and mirror_sides(); `front` is the front
    photo's camera (elevation, azimuth, lens). Unlike the front photo, a picture is not dropped where it
    disagrees with the generated colours: those are only guesses there, the picture knows better.
    Returns the new texture, mask and share, and for each picture how it was used."""
    import cv2
    import torch

    res = render.default_resolution[0]
    used: List[Dict[str, Any]] = []
    _, front_cos, _ = back_project(render, np.ones((res, res, 1), np.float32), *front)
    sees = torch.clamp((front_cos - PHOTO_FADE[0]) / (PHOTO_FADE[1] - PHOTO_FADE[0]), 0, 1)
    # How well the pictures painted so far show each spot (0: generated colours only).
    quality = torch.clamp(share, 0, 1) * (VIEW_MIRRORED + (1 - VIEW_MIRRORED) * sees)
    photo = quality.clone()  # the front photo's alone: it sets the colours
    plain = texture          # before any picture: the cameras are found against it
    found = {name: find_photo_view(render, rgba, log, texture=plain, around=azimuth) for name, (azimuth, rgba) in pictures.items()}

    def matched(tex, q, against, shown):
        """What to multiply a picture's colours by, from where `against` shows the same surface; None: too little."""
        both = ((q > 0.3) & (shown > 0.3))[..., 0]
        if int(both.sum()) < VIEW_COLOR_TEXELS:
            return None
        # Only brightness, and very little tint: front and back share just a slanted rim, where the two
        # often show different things (skin and shell), and that must not recolour the whole picture.
        gain = torch.median(against[both], dim=0).values.clamp(min=0.02) / torch.median(tex[both], dim=0).values.clamp(min=0.02)
        light = gain.median().clamp(1 / VIEW_MAX_GAIN, VIEW_MAX_GAIN)
        return light * (gain / gain.median()).clamp(1 / VIEW_MAX_TINT, VIEW_MAX_TINT)

    # The back picture shares next to nothing with the front photo, but it does with the side pictures.
    beside, besides = torch.zeros_like(plain), torch.zeros_like(quality)
    for name, (azimuth, rgba) in pictures.items() if "back" in pictures else ():
        elev, azim, iou, m, _, lens = found[name]
        if name == "back" or iou < VIEW_MIN_OVERLAP:
            continue
        rgb, cover = warp_photo(rgba, m, FIT, res)
        tex, cos, _ = back_project(render, rgb, elev, azim, lens)
        seen, _, _ = back_project(render, (cover > 0.99).astype(np.float32)[..., None], elev, azim, lens)
        q = (torch.clamp((cos - VIEW_FADE[0]) / (VIEW_FADE[1] - VIEW_FADE[0]), 0, 1) * torch.clamp(seen, 0, 1)).to(quality.dtype)
        gain = matched(tex, q, plain, photo)
        if gain is not None:
            beside = torch.where(q > besides, torch.clamp(tex * gain, 0, 1).to(beside.dtype), beside)
            besides = torch.maximum(besides, q)
    for name, (azimuth, rgba) in pictures.items():
        elev, azim, iou, m, like, lens = found[name]
        entry: Dict[str, Any] = dict(name=name, overlap=round(iou, 3), elevation=elev, azimuth=azim, likeness=round(like, 3),
                                     perspective=lens, used=iou >= VIEW_MIN_OVERLAP)
        used.append(entry)
        if not entry["used"]:
            log(f"{name} picture not painted on: outline overlap {iou:.2f} < {VIEW_MIN_OVERLAP}")
            continue
        edge = rgba.copy()
        ys, xs = np.nonzero(edge[..., 3] > 127)
        trim = max(2, int(EDGE_TRIM * max(np.ptp(ys) + 1, np.ptp(xs) + 1))) | 1
        edge[..., 3] = cv2.erode(edge[..., 3], np.ones((trim, trim), np.uint8))
        rgb, cover = warp_photo(edge, m, FIT, res)
        rgb, cover = _stretch_to_model(render, rgb, cover, texture, quality, (elev, azim, lens))
        erode = max(3, res // 170) | 1
        cover = cv2.erode((cover > 0.5).astype(np.float32), np.ones((erode, erode), np.uint8))
        cover *= ~_near_step(render, elev, azim, res, lens)
        cover = cv2.GaussianBlur(cover, (erode, erode), 0)
        tex, cos, _ = back_project(render, rgb, elev, azim, lens)
        seen, _, _ = back_project(render, cover[..., None], elev, azim, lens)
        # How squarely it sees a whole part, not every ridge on it: else the picture is cut up along them.
        outline = silhouette(render, elev, azim, res, lens).astype(np.float32)
        facet = render_texture(render, cos.float().expand(-1, -1, 3).contiguous(), elev, azim, res, lens)[..., 0]
        blur = lambda im: cv2.GaussianBlur(im.astype(np.float32), (0, 0), res / 60)
        broad = blur(facet * outline) / np.maximum(blur(outline), 1e-3) * outline
        cos = torch.where(cos > 0.1, back_project(render, broad[..., None], elev, azim, lens)[0], cos)
        facing = torch.clamp((cos - VIEW_FADE[0]) / (VIEW_FADE[1] - VIEW_FADE[0]), 0, 1)
        q = facing * torch.clamp(seen, 0, 1)
        # The front photo sets the colours: a picture in another light is moved to them where both show
        # the same surface.
        gain = matched(tex, q, plain, photo)
        if gain is None:
            gain = matched(tex, q, beside, besides)
        if gain is not None:
            tex = torch.clamp(tex * gain, 0, 1)
            rgb = np.clip(rgb * gain.cpu().numpy(), 0, 1)
            entry["gain"] = [round(float(g), 2) for g in gain]
        texture = _carry_colours(render, texture, mask, tex, q, quality)
        rgb, rim = _fit_rim(render, rgb, texture, q, (elev, azim, lens))
        tex, _, _ = back_project(render, rgb, elev, azim, lens)
        q = q * (1 - back_project(render, rim[..., None], elev, azim, lens)[0].clamp(0, 1))
        # A marking the pictures put in different places (an eye) comes from one of them, whole.
        wins, loses = _whose_markings(render, rgb, texture, q, quality, (elev, azim, lens))
        q, old = q * (1 - loses), quality * (1 - wins)
        # Otherwise the picture that sees a spot best gets it.
        w = q ** VIEW_SHARPNESS / torch.clamp(q ** VIEW_SHARPNESS + old ** VIEW_SHARPNESS, min=1e-9)
        w = w * torch.clamp(q * 1.8, 0, 1)  # where only a little of it reaches, it fades into what is there
        w = torch.where(mask, w, (w > 0.2).to(w.dtype))  # never mixed with an unpainted spot's black
        texture = (texture * (1 - w) + tex * w).to(texture.dtype)
        mask = mask | (w > 0.2)
        quality = torch.maximum(old, w * q)
        share = torch.maximum(share, (w * torch.clamp(q * 1.5, 0, 1)).to(share.dtype))
        entry["texels"] = round(float((w > 0.5).float().mean()), 3)
        log(f"{name} picture painted on: azimuth {azim:g}, outline overlap {iou:.2f}")
    return texture, mask, share, used


def _stretch_to_model(render, rgb: np.ndarray, cover: np.ndarray, texture, quality,
                      camera: Tuple[float, float, float]) -> Tuple[np.ndarray, np.ndarray]:
    """Gently stretches a picture onto the model, where a snout came out longer or a leg stands a little
    further out. Unlike refine_with_flow, only what is certain pulls: the outline, and what the other
    pictures already painted (an eye both show). The generated colours in between are only a guess, and
    follow along; pulling toward them would bend the picture's drawing. The picture is kept as it is when
    this does not bring the two closer."""
    import cv2

    res, work = rgb.shape[0], 512
    small = lambda im: cv2.resize(im.astype(np.float32), (work, work), interpolation=cv2.INTER_AREA)
    inside = small(silhouette(render, *camera[:2], res, camera[2]))
    there = small(render_texture(render, texture, *camera[:2], res, camera[2]))
    trust = small(render_texture(render, quality.float().expand(-1, -1, 3).contiguous(), *camera[:2], res, camera[2])[..., 0])
    # Both on the same plain background, unlike the creature's mean colour, so that the outlines show.
    mean = (there * inside[..., None]).sum((0, 1)) / max(1.0, float(inside.sum()))
    ground = np.where(mean > 0.5, 0.0, 1.0).astype(np.float32)
    on_ground = lambda im, alpha: im * alpha[..., None] + ground * (1 - alpha[..., None])
    gray = lambda im: cv2.cvtColor((np.clip(im, 0, 1) * 255).astype(np.uint8), cv2.COLOR_RGB2GRAY)
    a = on_ground(there, inside)
    small_rgb, on = small(rgb), small(cover)
    edge = cv2.morphologyEx((inside > 0.5).astype(np.uint8), cv2.MORPH_GRADIENT, np.ones((9, 9), np.uint8)).astype(np.float32)
    ys, xs = np.mgrid[0:work, 0:work].astype(np.float32)
    pull = lambda im, by: cv2.remap(im, xs + by[..., 0], ys + by[..., 1], cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT,
                                    borderValue=0)
    sure = np.maximum(trust, edge)[..., None]
    error = lambda im: float((np.abs(a - im) * sure).sum())
    total = np.zeros((work, work, 2), np.float32)
    best = first = error(on_ground(small_rgb, on))
    # Large parts first, then finer ones; a pass that does not help is not kept.
    for stiff in VIEW_STIFF:
        b = on_ground(pull(small_rgb, total), pull(on, total))
        flow = cv2.DISOpticalFlow_create(cv2.DISOPTICAL_FLOW_PRESET_MEDIUM).calc(gray(a), gray(b), None)
        weight = np.maximum(trust ** 2, 0.5 * edge) * (np.linalg.norm(flow, axis=-1) < VIEW_STRETCH * work)
        blur = lambda im: cv2.GaussianBlur(im, (0, 0), stiff * work)
        step = np.stack([blur(flow[..., i] * weight) for i in (0, 1)], -1) / (blur(weight) + 0.02)[..., None]
        trial = pull(total, step) + step
        e = error(on_ground(pull(small_rgb, trial), pull(on, trial)))
        if e < best:
            total, best = trial, e
    if best > 0.97 * first:
        return rgb, cover
    total = cv2.resize(total, (res, res), interpolation=cv2.INTER_LINEAR) * (res / work)
    ys, xs = np.mgrid[0:res, 0:res].astype(np.float32)
    return pull(rgb.astype(np.float32), total), pull(cover.astype(np.float32), total)


def _carry_colours(render, texture, mask, painted, q, quality):
    """The generated colours are often duller than the pictures'. Where the picture shows what was
    generated, the difference is known; it is carried over to the generated parts beside it that have the
    same colour (skin to skin, shell to shell), so the picture does not end in an edge."""
    import torch
    import torch.nn.functional as F

    size = texture.shape[0]
    step = max(1, size // 512)
    guess = ((0.75 - quality) / 0.3).clamp(0, 1) * mask.to(quality.dtype)  # what no picture shows yet (mirrored counts too)
    where = _texel_features(render, render.vtx_pos)
    small = lambda x: x[::step, ::step]
    soft = lambda x: F.avg_pool2d(x.permute(2, 0, 1)[None].float(), 2 * step + 1, 1, step, count_include_pad=False)[0].permute(1, 2, 0)
    soft3 = lambda x: F.avg_pool2d(x.permute(2, 0, 1)[None], 3, 1, 1)[0].permute(1, 2, 0)
    weight = guess * q.clamp(0, 1)
    have = soft(guess).clamp(min=1e-3)
    was = soft(texture * guess) / have
    lab = lambda x: torch.from_numpy(_lab(np.clip(x.cpu().numpy(), 0, 1).reshape(-1, 1, 3).astype(np.float32)).reshape(-1, 3)).to(texture.device).float()
    pick = (small(weight) > 0.5)[..., 0]
    goal = (small(guess) > 0.05)[..., 0]
    if int(pick.sum()) < 200 or not bool(goal.any()):
        return texture
    some = torch.nonzero(pick)
    some = some[torch.linspace(0, len(some) - 1, min(3000, len(some)), device=some.device).long()]
    at = lambda x: small(x)[some[:, 0], some[:, 1]]
    extent = float((render.vtx_pos.max(0).values - render.vtx_pos.min(0).values).max())
    known = torch.cat([at(where).float() / (VIEW_CARRY_REACH * extent), lab(at(was)) / VIEW_CARRY_COLOR], 1)
    change = (at(soft(painted)) - at(was)).clamp(-VIEW_CARRY_MAX, VIEW_CARRY_MAX)
    # A marking that only the picture shows (a stripe) is no difference in tone: what most of the surface
    # around says counts, and what is far from that does not.
    near = torch.exp(-0.5 * torch.cdist(known, known) ** 2)
    trust = torch.ones_like(change[:, :1])
    for agree in VIEW_CARRY_AGREE:
        usual = near @ (change * trust) / (near @ trust).clamp(min=1e-6)
        trust = torch.exp(-0.5 * ((change - usual).norm(dim=1, keepdim=True) / agree) ** 2)
    want = torch.cat([small(where)[goal].float() / (VIEW_CARRY_REACH * extent), lab(small(was)[goal]) / VIEW_CARRY_COLOR], 1)
    out = []
    for part in want.split(20000):
        k = torch.exp(-0.5 * torch.cdist(part, known) ** 2)
        out.append(k @ (change * trust) / (k @ trust + 0.002 * len(known)))  # far from all of them: no change
    field = torch.zeros_like(small(texture)).float()
    field[goal] = torch.cat(out)
    # Back to full size without drawing in the empty space between the texture's islands.
    filled = goal[..., None].float()
    for _ in range(4):
        near = soft3(filled)
        field = torch.where(filled > 0, field, soft3(field) / near.clamp(min=1e-6))
        filled = (near > 0).float()
    up = lambda x: F.interpolate(x.permute(2, 0, 1)[None], size=(size, size), mode="bilinear", align_corners=False)[0].permute(1, 2, 0)
    full = up(field) / up(filled).clamp(min=0.05)
    return (texture + full.to(texture.dtype) * guess).clamp(0, 1).to(texture.dtype)


def _fit_rim(render, picture: np.ndarray, texture, q, camera: Tuple[float, float, float]) -> Tuple[np.ndarray, np.ndarray]:
    """Where a picture sees the surface at a slant, near its outline, it has the least to say, and a small
    misfit puts one part's colours on another (an arm's on the shell behind it). The generated views, made
    with this picture in sight, are the better guess there. Returns the picture with its colours led over
    to theirs toward the rim, so that no edge shows, and where it is not to be used at all (H x W, 0..1)."""
    import cv2

    res = picture.shape[0]
    there = render_texture(render, texture, *camera[:2], res, camera[2])
    sees = render_texture(render, q.float().expand(-1, -1, 3).contiguous(), *camera[:2], res, camera[2])[..., 0]
    inside = (silhouette(render, *camera[:2], res, camera[2]) & (sees > 0.02) & (there.max(-1) > 0.01)).astype(np.float32)
    if inside.sum() < 100:
        return picture, np.zeros((res, res), np.float32)
    ramp = lambda x, a, b: np.clip((x - a) / (b - a), 0, 1)

    def smooth(im, where, sigma):
        return cv2.GaussianBlur(im * where[..., None], (0, 0), sigma) / np.maximum(cv2.GaussianBlur(where, (0, 0), sigma), 1e-3)[..., None]

    fine = res / 200
    a, b = (_lab(np.clip(smooth(im.astype(np.float32), inside, res / 90), 0, 1)).reshape(res, res, 3) for im in (picture, there))
    on = inside > 0
    off = (a - b) - np.median((a - b)[on], axis=0)  # apart from a difference all over
    differs = ((np.linalg.norm(off, axis=-1) > VIEW_RIM_DIFFER) & on).astype(np.uint8)
    k = max(3, res // 100) | 1
    disc = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k, k))
    differs = cv2.morphologyEx(cv2.morphologyEx(differs, cv2.MORPH_CLOSE, disc), cv2.MORPH_OPEN, disc)  # parts, no specks
    differs = cv2.dilate(differs, disc).astype(np.float32)
    slant = 1 - ramp(cv2.GaussianBlur(sees.astype(np.float32), (0, 0), fine), *VIEW_RIM)
    drop = differs * (slant > 0.35)
    drop = np.maximum(drop, ramp(cv2.GaussianBlur(drop, (0, 0), res / 80), 0, 0.5))  # fades out around what is dropped
    good = inside * (1 - np.clip(drop, 0, 1))
    lead = np.clip(smooth((there - picture).astype(np.float32), good, res / 40), -VIEW_RIM_LEAD, VIEW_RIM_LEAD)
    return np.clip(picture + lead * slant[..., None], 0, 1).astype(np.float32), drop


def _whose_markings(render, picture: np.ndarray, texture, q, quality, camera: Tuple[float, float, float]):
    """Two pictures never fit a model to the pixel. Where they meet, an eye can then show up twice, or be
    cut in half. In the new picture's view, patches where it and what is already painted differ are
    found, patches close together count as one (both places of the same eye), and each goes as a whole to
    whichever shows it better. Returns (the new one wins, it loses), T x T x 1 each, 0..1."""
    import cv2
    import torch

    res = picture.shape[0]
    there = render_texture(render, texture, *camera[:2], res, camera[2])
    q_new = render_texture(render, q.float().expand(-1, -1, 3).contiguous(), *camera[:2], res, camera[2])[..., 0]
    q_old = render_texture(render, quality.float().expand(-1, -1, 3).contiguous(), *camera[:2], res, camera[2])[..., 0]
    sigma = res / 256
    d_e = np.linalg.norm(_lab(cv2.GaussianBlur(picture.astype(np.float32), (0, 0), sigma))
                         - _lab(cv2.GaussianBlur(there.astype(np.float32), (0, 0), sigma)), axis=1).reshape(res, res)
    # What is only generated (q_old 0) is a guess: there the picture wins its markings at once.
    shared = q_new > 0.05
    differ = (shared & (d_e > VIEW_DIFFER)).astype(np.uint8)
    differ = cv2.morphologyEx(differ, cv2.MORPH_OPEN, np.ones((max(2, res // 400),) * 2, np.uint8))  # not single lines
    k = max(3, int(VIEW_SAME_MARK * res)) | 1
    near = cv2.dilate(differ, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k, k))) * ((q_new > 0.01) | (q_old > 0.01))
    count, label = cv2.connectedComponents(near.astype(np.uint8))
    on = shared.reshape(-1)
    new, old = (np.bincount(label.reshape(-1)[on], weights=x.reshape(-1)[on], minlength=count) for x in (q_new, q_old))
    better = new > old
    wins = ((label > 0) & better[label]).astype(np.float32)
    loses = ((label > 0) & ~better[label]).astype(np.float32)
    out = []
    for part in (wins, loses):
        soft = cv2.GaussianBlur(part, (0, 0), res / 400)
        back, cos, _ = back_project(render, soft[..., None].astype(np.float32), *camera)
        out.append(torch.clamp(back, 0, 1) * (cos > 0).to(back.dtype))
    return out


def _near_step(render, elev: float, azim: float, res: int, lens: float) -> np.ndarray:
    """Pixels of a view next to a jump in depth (an arm in front of the body): a small misfit there
    paints the arm onto the body."""
    import cv2
    import torch

    with _camera(render, elev, azim, lens):
        pos_camera, pos_clip = render.get_pos_from_mvp(elev, azim, None, None)
    rast, _ = render.raster_rasterize(pos_clip, render.pos_idx, resolution=[res, res])
    z, _ = render.raster_interpolate(pos_camera.reshape(-1, 4)[:, 2:3].contiguous()[None, ...], rast, render.pos_idx)
    depth = z.reshape(res, res).cpu().numpy().astype(np.float32)
    inside = (rast[0, ..., -1] > 0).cpu().numpy()
    k = np.ones((max(3, res // 128) | 1,) * 2, np.uint8)
    high = cv2.dilate(np.where(inside, depth, -1e3).astype(np.float32), k)
    low = cv2.erode(np.where(inside, depth, 1e3).astype(np.float32), k)
    size = float(np.linalg.norm(np.ptp(render.vtx_pos[:, :3].cpu().numpy(), axis=0)))
    return inside & (high - low > VIEW_GAP * size) & (high > -1e2) & (low < 1e2)


# Mirror (mirror_hidden_side): the side of the model the photo does not show is painted only from
# the generated views, which often invent blotches and stray marks there. Creatures are left-right
# symmetric, so it takes the colours of the matching point on the photo's side instead.
# Photo camera's cosine on a texel. Hidden (takes its mirror image's colours) at or below the first,
# kept above the second: only what the photo can't see is replaced (84 to 70 degrees of slant), so the
# edge of the mirrored part runs along the outline and not through the far eye of a three-quarter photo.
MIRROR_HIDDEN = (0.10, 0.35)
# Colours are only copied from where the photo sees the surface well: not from at or below the first,
# fully above the second.
MIRROR_SEEN = (0.30, 0.65)
MIRROR_MATCH = 0.01           # a mirrored point must be this close to the surface (share of the model's size)
MIRROR_MIN_SYMMETRIC = 0.6    # share of the surface that must be mirror-symmetric to mirror at all
MIRROR_NORMAL = 0.5           # the mirrored surface must face the same way (dot of normals)
# (What the photo clearly shows is not painted over here: copying texel by texel at a slant puts half
# a second eye beside the first. match_halves copies whole halves instead, which cannot do that.)

# Both halves alike (match_halves).
MATCH_MIN_TURN = 8.0      # degrees between the photo's direction and the mirror plane; below, it shows both sides alike
# Share of the surface that must be mirror-symmetric. On a body in a lopsided pose the plane misses
# the middle of the face; the app clones a side after straightening the pose (src/core/pose/cloneSide.ts).
MATCH_MIN_SYMMETRIC = 0.55
MATCH_REACH = 0.03        # a mirrored point may be this far off the surface (share of the model's size)
MATCH_RIM_NORMAL = -0.3   # as MIRROR_NORMAL, for the rims of raised patches
MATCH_AREA = 0.05         # radius of the area around a point that must be alike too (share of the size)
MATCH_AREA_SHARE = (0.65, 0.8)  # how much of that area must be alike: none of the copy, all of it
MATCH_SMOOTH = 0.012      # the edge of a part that is not alike fades over this distance (share of the size)


def _texel_features(render, per_vertex):
    """Per-vertex values (N x C torch, indexed like render.vtx_pos) interpolated to every texel."""
    import torch

    feat = torch.zeros((render.vtx_uv.shape[0], per_vertex.shape[1]), dtype=torch.float32, device=per_vertex.device)
    feat[render.uv_idx.long().reshape(-1)] = per_vertex[render.pos_idx.long().reshape(-1)].float()
    return render.uv_feature_map(feat)


def find_mirror_plane(points: np.ndarray, seed: int = 0) -> Tuple[np.ndarray, float, float]:
    """The vertical plane (z is up) the surface `points` (N x 3) is most mirror-symmetric about.
    Returns its normal, its offset (plane: x . normal = offset) and the share of the surface that
    lands within MIRROR_MATCH of the surface when mirrored."""
    from scipy.spatial import cKDTree

    rng = np.random.default_rng(seed)
    size = float(np.linalg.norm(points.max(0) - points.min(0)))
    tree = cKDTree(points)
    probe = points[rng.choice(len(points), min(4000, len(points)), replace=False)]
    center = points.mean(0)

    def score(theta: float, off: float) -> Tuple[float, float]:
        n = np.array([np.cos(theta), np.sin(theta), 0.0])
        d = (probe - center) @ n - off
        dist, _ = tree.query(probe - 2 * d[:, None] * n)
        dist = dist / size
        return float(np.minimum(dist, 0.05).mean()), float((dist < MIRROR_MATCH).mean())

    best = min(((score(t, 0.0)[0], t, 0.0) for t in np.radians(np.arange(0, 180, 3))))
    _, t0, _ = best
    for t in t0 + np.radians(np.arange(-3, 3.01, 0.5)):
        for off in np.linspace(-0.04, 0.04, 9) * size:
            best = min(best, (score(t, off)[0], t, off))
    _, theta, off = best
    n = np.array([np.cos(theta), np.sin(theta), 0.0])
    return n, float(off + center @ n), score(theta, off)[1]


def mirror_hidden_side(render, texture, mask, p_elev: float, p_azim: float,
                       log: Log = lambda _: None, lens: float = 0.0) -> Tuple["object", "object", Dict[str, Any]]:
    """Paints the texels the photo camera does not see with the colours of their mirror image on the
    side it does see, where the model is mirror-symmetric (a leg in another pose keeps its own).
    `texture` T x T x 3 and `mask` T x T x 1 (painted texels) as bake() returns them."""
    import torch
    from scipy.spatial import cKDTree

    info: Dict[str, Any] = {}
    pos = _texel_features(render, render.vtx_pos)
    covered = _texel_features(render, torch.ones_like(render.vtx_pos[:, :1]))[..., 0] > 0.5
    import trimesh

    normals = torch.tensor(trimesh.geometry.mean_vertex_normals(
        vertex_count=render.vtx_pos.shape[0], faces=render.pos_idx.cpu().numpy(),
        face_normals=trimesh.triangles.normals(render.vtx_pos[render.pos_idx.long()].cpu().numpy())[0]),
        dtype=torch.float32, device=render.vtx_pos.device)
    nrm = _texel_features(render, normals)
    # Projected at the texture's size, so every texel the camera sees gets a value.
    res = max(render.default_resolution[0], int(texture.shape[0]))
    _, cos, _ = back_project(render, np.ones((res, res, 1), np.float32), p_elev, p_azim, lens)
    # Close pinholes the projection leaves (a texel between two picture pixels).
    square = torch.nn.functional.max_pool2d(torch.clamp(cos[..., 0], 0, 1)[None, None], 3, 1, 1)[0, 0]
    seen = torch.clamp((square - MIRROR_SEEN[0]) / (MIRROR_SEEN[1] - MIRROR_SEEN[0]), 0, 1)
    shown = torch.clamp((square - MIRROR_HIDDEN[0]) / (MIRROR_HIDDEN[1] - MIRROR_HIDDEN[0]), 0, 1)

    cov = covered.cpu().numpy()
    P = pos.cpu().numpy()[cov].astype(np.float64)
    N = nrm.cpu().numpy()[cov].astype(np.float64)
    N /= np.maximum(np.linalg.norm(N, axis=1, keepdims=True), 1e-8)
    S = seen.cpu().numpy()[cov]  # as a source of colours
    K = shown.cpu().numpy()[cov]  # as a place that keeps its own
    if len(P) < 1000:
        info["mirrored"] = 0.0
        return texture, mask, info
    rng = np.random.default_rng(0)
    sample = P[rng.choice(len(P), min(40000, len(P)), replace=False)]
    normal, offset, symmetric = find_mirror_plane(sample)
    info["symmetric"] = round(symmetric, 3)
    size = float(np.linalg.norm(P.max(0) - P.min(0)))
    if symmetric < MIRROR_MIN_SYMMETRIC:
        log(f"hidden side not mirrored: the model is mirror-symmetric on only {symmetric:.0%} of it")
        info["mirrored"] = 0.0
        return texture, mask, info

    # Only from painted texels: an unpainted one is black, and copying it would keep the fill-in
    # step (uv_inpaint) from colouring that spot.
    painted = mask.reshape(-1).cpu().numpy()[covered.reshape(-1).cpu().numpy()]
    src = (S > 0.5) & painted
    if not src.any():
        return texture, mask, info
    targets = np.arange(len(S))
    tree = cKDTree(P[src])
    src_index = np.nonzero(src)[0]
    d = P[targets] @ normal - offset
    q = P[targets] - 2 * d[:, None] * normal
    qn = N[targets] - 2 * (N[targets] @ normal)[:, None] * normal
    # Bounded search: most mirrored points (the back, the belly) have no partner on the photo's side.
    dist, idx = tree.query(q, k=4, distance_upper_bound=MIRROR_MATCH * size, workers=-1)
    found = np.isfinite(dist)
    idx = np.where(found, idx, 0)
    dist = np.where(found, dist, np.inf)
    # The nearest of the 4 whose surface faces the mirrored way (not the other face of a thin spike).
    agree = np.einsum("tkc,tc->tk", N[src_index[idx]], qn)
    facing = (agree >= MIRROR_NORMAL) & found
    pick = np.argmax(facing, axis=1)
    rows = np.arange(len(pick))
    ok = facing[rows, pick]
    chosen = src_index[idx[rows, pick]]
    near = dist[rows, pick] / size
    close = np.clip(2 - 2 * near / MIRROR_MATCH, 0, 1) * ok
    # As far as the mirrored point is seen well and the texel itself is hidden.
    w = np.minimum(close, S[chosen]) * (1 - K[targets])
    keep = w > 1e-3
    targets, chosen, w = targets[keep], chosen[keep], w[keep]
    w = np.where(painted[targets], w, w > 0.5).astype(np.float32)  # never mixed with an unpainted texel's black

    flat = texture.reshape(-1, texture.shape[-1]).clone()
    cov_index = torch.nonzero(covered.reshape(-1), as_tuple=False)[:, 0].cpu().numpy()
    t_idx = torch.tensor(cov_index[targets], device=flat.device)
    s_idx = torch.tensor(cov_index[chosen], device=flat.device)
    wt = torch.tensor(w, dtype=flat.dtype, device=flat.device)[:, None]
    flat[t_idx] = flat[t_idx] * (1 - wt) + flat[s_idx] * wt
    new_mask = mask.reshape(-1).clone()
    new_mask[t_idx[wt[:, 0] > 0.5]] = True
    hidden = float((K < 0.5).mean())
    info["mirrored"] = round(float(((w > 0.5) & (K[targets] < 0.5)).sum()) / max(1, int((K < 0.5).sum())), 3)
    log(f"hidden side mirrored from the photo's side: {info['mirrored']:.0%} of the {hidden:.0%} of the model the "
        f"photo does not see (model mirror-symmetric on {symmetric:.0%})")
    return flat.reshape(texture.shape), new_mask.reshape(mask.shape), info


def match_halves(render, texture, mask, p_elev: float, p_azim: float,
                 log: Log = lambda _: None, lens: float = 0.0) -> Tuple["object", "object", Dict[str, Any]]:
    """Gives both halves of a mirror-symmetric creature the same markings: everything on the half
    the photo sees at a slant (the far eye of a three-quarter photo is squeezed, cut off or guessed)
    is replaced by the mirror image of the half the photo sees best. Whole halves up to the mirror
    plane, so an eye is always replaced as a whole. Parts whose shape has no mirror image (a tail that
    curls to one side, a raised arm) keep their own colours."""
    import torch
    import trimesh
    from scipy.spatial import cKDTree

    info: Dict[str, Any] = {"matched": 0.0}
    pos = _texel_features(render, render.vtx_pos)
    covered = _texel_features(render, torch.ones_like(render.vtx_pos[:, :1]))[..., 0] > 0.5
    normals = torch.tensor(trimesh.geometry.mean_vertex_normals(
        vertex_count=render.vtx_pos.shape[0], faces=render.pos_idx.cpu().numpy(),
        face_normals=trimesh.triangles.normals(render.vtx_pos[render.pos_idx.long()].cpu().numpy())[0]),
        dtype=torch.float32, device=render.vtx_pos.device)
    nrm = _texel_features(render, normals)
    cov = covered.cpu().numpy()
    P = pos.cpu().numpy()[cov].astype(np.float32)
    if len(P) < 1000:
        return texture, mask, info
    N = nrm.cpu().numpy()[cov].astype(np.float32)
    N /= np.maximum(np.linalg.norm(N, axis=1, keepdims=True), 1e-8)
    rng = np.random.default_rng(0)
    normal, offset, symmetric = find_mirror_plane(P[rng.choice(len(P), min(40000, len(P)), replace=False)].astype(np.float64))
    info["symmetric"] = round(symmetric, 3)
    if symmetric < MATCH_MIN_SYMMETRIC:
        log(f"halves not matched: the model is mirror-symmetric on only {symmetric:.0%} of it")
        return texture, mask, info

    # The half the photo sees best: where the surface it sees faces it most squarely.
    res = max(render.default_resolution[0], int(texture.shape[0]))
    _, cos, _ = back_project(render, np.ones((res, res, 1), np.float32), p_elev, p_azim, lens)
    square = np.clip(cos[..., 0].cpu().numpy()[cov], 0, 1)
    side = P @ normal.astype(np.float32) - offset
    seen = square > 0.2
    if seen.sum() < 100:
        return texture, mask, info
    # The photo's direction: the mean normal of what faces it squarely, against the mirror plane.
    front = N[square > 0.9].mean(0) if (square > 0.9).sum() > 100 else N[seen].mean(0)
    # The renderer mirrors the mesh, so its normals may point inwards; what the photo sees lies
    # towards the camera.
    if front @ (P[seen].mean(0) - P.mean(0)) < 0:
        front = -front
    turn = float(np.degrees(np.arcsin(np.clip(front @ normal / max(np.linalg.norm(front), 1e-8), -1, 1))))
    info["turn"] = round(turn, 1)
    if abs(turn) < MATCH_MIN_TURN:
        log(f"halves not matched: the photo shows both sides alike ({abs(turn):.0f} degrees off the middle)")
        return texture, mask, info
    if turn < 0:
        normal, offset, side = -normal, -offset, -side
    size = float(np.linalg.norm(P.max(0) - P.min(0)))

    good = np.nonzero(side > -0.002 * size)[0]
    weak = np.nonzero(side < 0)[0]
    tree = cKDTree(P[good])
    n32 = normal.astype(np.float32)
    q = P[weak] - 2 * side[weak, None] * n32
    qn = N[weak] - 2 * (N[weak] @ n32)[:, None] * n32
    dist, idx = tree.query(q, k=6, distance_upper_bound=MATCH_REACH * size, workers=-1)
    found = np.isfinite(dist)
    idx = np.where(found, idx, 0)
    # The nearest whose surface faces the mirrored way (not the other face of a thin spike).
    agree = np.einsum("tkc,tc->tk", N[good[idx]], qn)
    facing = (agree >= MIRROR_NORMAL) & found
    # The rim of a raised patch may have no twin: it takes the nearest surface that does not face
    # away, or the old patch's outline would stay behind.
    facing = np.where(facing.any(1)[:, None], facing, (agree >= MATCH_RIM_NORMAL) & found)
    pick = np.argmax(facing, axis=1)
    rows = np.arange(len(pick))
    ok = facing[rows, pick]
    near = np.where(ok, dist[rows, pick] / size, 1.0)
    alike = np.clip(2 - 2 * near / MATCH_REACH, 0, 1).astype(np.float32)
    # Judged over a neighbourhood, so single texels do not keep a speck of the old eye.
    probe = rng.choice(len(weak), min(60000, len(weak)), replace=False)
    near_d, near_i = cKDTree(P[weak[probe]]).query(P[weak], k=12, workers=-1)
    # (Surface with only its other face nearby says nothing either way.)
    telling = (ok | ~found.any(1))[probe]
    fall = np.exp(-(near_d / (MATCH_SMOOTH * size)) ** 2) * np.where(telling, 1.0, 0.02)[near_i] + 1e-6
    w = (alike[probe][near_i] * fall).sum(1) / fall.sum(1)
    w = np.clip((w - 0.35) / 0.3, 0, 1)
    # And over the whole area around it: where the two sides are shaped differently, a few matching
    # spots would only make a patchwork of both.
    few = probe[:8000]
    good_enough = np.where(telling[:8000], alike[few], np.nan)
    around = cKDTree(P[weak[few]]).query_ball_point(P[weak[few]], MATCH_AREA * size, workers=-1)
    area = np.array([np.nan_to_num(np.nanmean(np.r_[good_enough[a], 0.5])) for a in around], np.float32)
    area_d, area_i = cKDTree(P[weak[few]]).query(P[weak], k=8, workers=-1)
    fall = np.exp(-(area_d / (0.3 * MATCH_AREA * size)) ** 2) + 1e-6
    area = (area[area_i] * fall).sum(1) / fall.sum(1)
    w = w * np.clip((area - MATCH_AREA_SHARE[0]) / (MATCH_AREA_SHARE[1] - MATCH_AREA_SHARE[0]), 0, 1)

    flat = texture.reshape(-1, texture.shape[-1]).clone()
    cov_index = np.nonzero(cov.reshape(-1))[0]
    painted = mask.reshape(-1).cpu().numpy()
    # The colour between the nearest texels (one nearest texel alone gives ragged outlines).
    sample = P[good[rng.choice(len(good), min(4000, len(good)), replace=False)]]
    texel = float(np.median(tree.query(sample, k=2)[0][:, 1]))  # distance between neighbouring texels
    step = np.where(facing & painted[cov_index[good[idx]]], dist, np.inf)
    usable = np.isfinite(step)
    first = np.where(usable.any(1), step.min(1), 0)[:, None]
    mix = np.where(usable, np.exp(-0.5 * ((np.where(usable, step, 0) - first) / max(texel, 1e-9)) ** 2), 0)
    total = mix.sum(1)
    orphan = weak[(total <= 0) & (w > 0.5)]  # inside a part that is alike, but nothing to copy: filled in below
    w = np.where(total > 0, w, 0)
    w = np.where(painted[cov_index[weak]], w, w > 0.5)  # never mixed with an unpainted texel's black
    keep = w > 1e-3
    t_idx = torch.tensor(cov_index[weak[keep]], device=flat.device)
    s_idx = torch.tensor(cov_index[good[idx[keep]]], device=flat.device)
    share = torch.tensor(mix[keep] / total[keep, None], dtype=flat.dtype, device=flat.device)
    wt = torch.tensor(w[keep], dtype=flat.dtype, device=flat.device)[:, None]
    flat[t_idx] = flat[t_idx] * (1 - wt) + (flat[s_idx] * share[..., None]).sum(1) * wt
    new_mask = mask.reshape(-1).clone()
    new_mask[t_idx[wt[:, 0] > 0.5]] = True
    # Painted texels just outside the texture's islands still hold the old colours, which would show
    # as an outline: they are filled again from the new ones (uv_inpaint).
    changed = torch.zeros(covered.shape, dtype=torch.float32, device=flat.device)
    changed.reshape(-1)[t_idx[wt[:, 0] > 0.5]] = 1
    beside = torch.nn.functional.max_pool2d(changed[None, None], 9, 1, 4)[0, 0] > 0
    new_mask[(beside & ~covered.to(flat.device)).reshape(-1)] = False
    new_mask[torch.tensor(cov_index[orphan], device=flat.device)] = False
    info["matched"] = round(float((w > 0.5).mean()), 3)
    log(f"both halves matched: {info['matched']:.0%} of the half the photo sees at a slant ({abs(turn):.0f} degrees) "
        f"took the other half's markings (model mirror-symmetric on {symmetric:.0%})")
    return flat.reshape(texture.shape), new_mask.reshape(mask.shape), info


def mirror_sides(render, texture, mask, p_elev: float, p_azim: float,
                 log: Log = lambda _: None, lens: float = 0.0) -> Tuple["object", "object", Dict[str, Any]]:
    """Both halves alike (match_halves), then what is still hidden from its mirror image
    (mirror_hidden_side), which also reaches parts of the half the photo sees best."""
    texture, mask, info = match_halves(render, texture, mask, p_elev, p_azim, log, lens)
    texture, mask, hidden = mirror_hidden_side(render, texture, mask, p_elev, p_azim, log, lens)
    return texture, mask, {**info, **hidden}


# Clean colours (the "game-art" look): edge-preserving flattening at FLAT_RADIUS texels (for a 2048
# texture; scaled with the size) and FLAT_RANGE colour levels, FLAT_KEEP of the original mixed back
# for soft shading, then saturation times FLAT_SATURATION.
FLAT_RADIUS = 8
FLAT_RANGE = 28
FLAT_KEEP = 0.15
FLAT_SATURATION = 1.25
FLAT_LEVELS = 3  # image pyramid levels: wider blotches are flattened too
# With the photo painted on, its own drawing (scales, fur, facets) is kept this much, and colours are
# only lifted a little: they already are the photo's.
FLAT_KEEP_PHOTO = 0.95
FLAT_KEEP_BESIDE = 0.4  # ... and next to it, the generated views' own drawing: flat parts look unfinished beside the photo
FLAT_SATURATION_PHOTO = 1.08


def clean_texture(texture: np.ndarray, photo_share: Optional[np.ndarray] = None) -> np.ndarray:
    """Evens out a finished texture (H x W x 3, uint8): blotches from blending views and the photo's
    shading are flattened into clean colour regions, while edges between regions (a spike's tip, an
    eye's pupil and highlight) stay sharp; then colours are made a little more vivid. Run after the
    gaps between UV islands are filled, so no black seeps in from them. `photo_share` (H x W, 0..1) is
    how much of each texel comes from the photo: there the detail is kept, only blotches from blending
    the generated views are flattened."""
    import cv2

    tex = np.ascontiguousarray(texture[..., :3]).astype(np.uint8)
    radius = max(3, round(FLAT_RADIUS * tex.shape[0] / 2048))
    flat = cv2.pyrMeanShiftFiltering(tex, radius, FLAT_RANGE, maxLevel=FLAT_LEVELS)
    flat = cv2.bilateralFilter(flat, 7, 25, 5)
    keep = np.full(tex.shape[:2], FLAT_KEEP, np.float32)
    if photo_share is not None:
        keep[:] = FLAT_KEEP_BESIDE
        share = cv2.GaussianBlur(np.clip(photo_share, 0, 1).astype(np.float32), (0, 0), max(1.0, radius / 2))
        keep += (FLAT_KEEP_PHOTO - FLAT_KEEP_BESIDE) * np.clip(share * 1.5 - 0.25, 0, 1)
    mix = flat.astype(np.float32) * (1 - keep[..., None]) + tex.astype(np.float32) * keep[..., None]
    hsv = cv2.cvtColor(np.clip(mix, 0, 255).astype(np.uint8), cv2.COLOR_RGB2HSV).astype(np.float32)
    hsv[..., 1] = np.clip(hsv[..., 1] * (FLAT_SATURATION if photo_share is None else FLAT_SATURATION_PHOTO), 0, 255)
    return cv2.cvtColor(hsv.astype(np.uint8), cv2.COLOR_HSV2RGB)


# Seams (level_seams): the texture is cut into islands, and two islands meet along every seam of the
# model. Each side is painted separately (and cleaned separately), so the colours on the two sides
# rarely agree, which shows as a thin line on the model (often down the middle of the face). This
# pulls both sides of every seam to their shared average, fading out over SEAM_DEPTH texels (for a
# 2048 texture; scaled with the size). Only the smooth colour is levelled (compared after a small
# blur), so sharp detail next to a seam stays sharp.
SEAM_DEPTH = 8
SEAM_BLUR = 1.5


def _seam_edges(render) -> np.ndarray:
    """Seams of the render's mesh as an E x 2 x 3 array of texel coordinates: for each seam edge
    and each of its two sides, (start, end, opposite corner of the face) as x, y in texels."""
    pos = render.vtx_pos.cpu().numpy().astype(np.float64)
    fp = render.pos_idx.cpu().numpy().astype(np.int64)
    fu = render.uv_idx.cpu().numpy().astype(np.int64)
    uv = render.vtx_uv.cpu().numpy().astype(np.float64)
    size = render.texture_size if isinstance(render.texture_size, int) else render.texture_size[0]
    # The same corner can be stored as several vertices (one per island): weld by position.
    scale = max(float(np.ptp(pos, 0).max()), 1e-9) * 1e-6
    _, wid = np.unique(np.round(pos / scale).astype(np.int64), axis=0, return_inverse=True)
    wid = wid.reshape(-1)
    k0 = np.array([0, 1, 2]); k1 = np.array([1, 2, 0]); k2 = np.array([2, 0, 1])
    a = wid[fp[:, k0]].reshape(-1); b = wid[fp[:, k1]].reshape(-1)
    ua = fu[:, k0].reshape(-1); ub = fu[:, k1].reshape(-1); uc = fu[:, k2].reshape(-1)
    key = np.minimum(a, b) * (wid.max() + 1) + np.maximum(a, b)
    order = np.argsort(key, kind="stable")
    ks = key[order]
    first = np.nonzero((ks[:-1] == ks[1:]) & np.r_[True, ks[1:-1] != ks[:-2]] & np.r_[ks[2:] != ks[1:-1], True])[0]
    i, j = order[first], order[first + 1]
    # Line side j up with side i (same start corner).
    flip = a[j] != a[i]
    ja = np.where(flip, ub[j], ua[j]); jb = np.where(flip, ua[j], ub[j])
    tx = lambda idx: np.stack([uv[idx, 0] * size - 0.5, uv[idx, 1] * size - 0.5], -1)
    s1 = np.stack([tx(ua[i]), tx(ub[i]), tx(uc[i])], 1)
    s2 = np.stack([tx(ja), tx(jb), tx(uc[j])], 1)
    differ = (np.abs(s1[:, :2] - s2[:, :2]).max(axis=(1, 2)) > 0.5)
    return np.stack([s1[differ], s2[differ]], 1)


def _bilinear(img: np.ndarray, x: np.ndarray, y: np.ndarray) -> np.ndarray:
    h, w = img.shape[:2]
    x = np.clip(x, 0, w - 1.001); y = np.clip(y, 0, h - 1.001)
    x0 = x.astype(np.int64); y0 = y.astype(np.int64)
    fx = (x - x0)[:, None]; fy = (y - y0)[:, None]
    return (img[y0, x0] * (1 - fx) * (1 - fy) + img[y0, x0 + 1] * fx * (1 - fy)
            + img[y0 + 1, x0] * (1 - fx) * fy + img[y0 + 1, x0 + 1] * fx * fy)


def level_seams(render, texture: np.ndarray, log: Log = lambda _: None) -> np.ndarray:
    """Evens out the colours across the texture's seams (H x W x 3 uint8, as uv_inpaint returns it).
    Returns the new texture."""
    import cv2

    edges = _seam_edges(render)
    if len(edges) == 0:
        return texture
    tex = texture[..., :3].astype(np.float32)
    h, w = tex.shape[:2]
    # Blurred from the model's own texels only (not the gaps between islands).
    import torch
    inside = (_texel_features(render, torch.ones_like(render.vtx_pos[:, :1]))[..., 0] > 0.5).cpu().numpy().astype(np.float32)
    if inside.shape != (h, w):
        inside = cv2.resize(inside, (w, h), interpolation=cv2.INTER_NEAREST)
    sigma = SEAM_BLUR * w / 2048 + 0.5
    smooth = cv2.GaussianBlur(tex * inside[..., None], (0, 0), sigma) / np.maximum(cv2.GaussianBlur(inside, (0, 0), sigma), 1e-3)[..., None]
    depth = max(3.0, SEAM_DEPTH * w / 2048)
    start, end, opp = edges[:, :, 0], edges[:, :, 1], edges[:, :, 2]          # E x 2 x 2
    along = end - start
    length = np.linalg.norm(along, axis=-1).max(axis=1)                         # E
    unit = along / np.maximum(np.linalg.norm(along, axis=-1, keepdims=True), 1e-9)
    inward = np.stack([-unit[..., 1], unit[..., 0]], -1)
    side = np.sign(np.einsum("esc,esc->es", opp - start, inward))[..., None]
    inward = inward * np.where(side == 0, 1, side)
    # Sample points along every edge, about two per texel.
    n = np.maximum(2, np.ceil(length * 2).astype(np.int64) + 1)
    e_id = np.repeat(np.arange(len(edges)), n)
    t = np.concatenate([np.linspace(0, 1, k) for k in n])[:, None]
    p = [start[e_id, s] + along[e_id, s] * t for s in (0, 1)]
    c = [_bilinear(smooth, p[s][:, 0] + inward[e_id, s, 0] * 0.75, p[s][:, 1] + inward[e_id, s, 1] * 0.75) for s in (0, 1)]
    target = (c[0] + c[1]) / 2
    num = np.zeros((h * w, 3), np.float64)
    den = np.zeros(h * w, np.float64)
    for s in (0, 1):
        delta = target - c[s]
        for d in np.arange(-1.0, depth + 0.01, 0.5):
            fall = 1.0 if d <= 0.75 else max(0.0, 1 - (d - 0.75) / (depth - 0.75))
            if fall <= 0:
                continue
            q = p[s] + inward[e_id, s] * d
            x = np.clip(np.rint(q[:, 0]).astype(np.int64), 0, w - 1)
            y = np.clip(np.rint(q[:, 1]).astype(np.int64), 0, h - 1)
            idx = y * w + x
            np.add.at(num, idx, delta * fall)
            np.add.at(den, idx, 1.0)
    hit = den > 0
    out = tex.reshape(-1, 3).copy()
    out[hit] += (num[hit] / den[hit, None]).astype(np.float32)
    before = float(np.linalg.norm(c[0] - c[1], axis=1).mean())
    log(f"texture seams levelled: {len(edges)} seam edges, mean colour step {before:.1f} -> 0 (0-255 RGB)")
    return np.clip(out.reshape(h, w, 3), 0, 255).astype(np.uint8)
