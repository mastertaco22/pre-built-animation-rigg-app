"""Legs drawn twice: a front and a back picture both show the same two legs. The shape model often does
not see that they are the same, and builds them once at the front and once more at the back.

With a side picture, such a second pair stands where that picture shows nothing (unseen_pair); the shape
is then made from the front and the sides only. Without one, the shape made from the front photo alone
does not have it (doubled_pair), and the creature's left side is drawn without it (side_without). With that drawing as the missing side picture, the shape
model puts the legs where they belong and keeps everything else the back picture shows (a tail, a shell).

The shape model's frame: +Y up, the creature faces +Z, its left side is +X."""
from typing import List, NamedTuple, Optional, Tuple

import numpy as np

GRID = 256                # slices are looked at as GRID x GRID pictures from above
FOOT_LEVELS = (0.03, 0.05, 0.07)  # heights (share of the creature's) at which feet are counted
FOOT_MIN = 0.0006         # smallest foot, as a share of the slice picture
SIDEWAYS = 0.10           # feet are this far from the middle (share of the width); a tail is not
APART = 0.12              # a second pair is this far behind the first one (share of the length)
CLIMB, CLIMB_STEP = 0.5, 0.01  # a leg is followed upwards at most this far
THIGH, THIGH_WIDER = 0.2, 0.15  # above (share of the height) and beside (of its width) a removed leg: its thigh
FOOT_HEIGHT = 0.1         # the lowest part of a leg, looked for in a side picture
PICTURE_EDGE = 0.015      # a side picture's outline may be off by this (share of its size)
SHOWN, NOT_SHOWN = 0.6, 0.35  # a pair is in a side picture from the first share on, and is not below the second
MERGED = 2.2              # a slice this much bigger than the leg so far is the body


class Pair(NamedTuple):
    depth: float                       # where along the length (0 = back, 1 = front)
    level: float                       # height at which it was found
    feet: Tuple[np.ndarray, np.ndarray]  # masks in the slice picture


def _box(mesh) -> Tuple[np.ndarray, np.ndarray, float]:
    lo, hi = np.asarray(mesh.vertices).min(0), np.asarray(mesh.vertices).max(0)
    return lo, hi, float(max(hi[0] - lo[0], hi[2] - lo[2])) * 1.05


def _slice(tri: np.ndarray, lo, hi, size: float, height: float) -> np.ndarray:
    """The solid cut at `height` (share of the creature's height), from above: rows are Z, columns X."""
    import cv2

    y = lo[1] + height * (hi[1] - lo[1])
    d = tri[..., 1] - y
    d[d == 0] = 1e-9
    cut = tri[(d.min(1) < 0) & (d.max(1) > 0)]
    image = np.zeros((GRID, GRID), np.uint8)
    if not len(cut):
        return image
    d = cut[..., 1] - y
    d[d == 0] = 1e-9
    ends = []
    for i, j in ((0, 1), (1, 2), (2, 0)):
        t = d[:, i] / np.where(d[:, i] == d[:, j], 1, d[:, i] - d[:, j])
        p = cut[:, i] + (cut[:, j] - cut[:, i]) * t[:, None]
        ends.append(np.where((d[:, i] * d[:, j] < 0)[:, None], p, np.nan))
    ends = np.stack(ends, 1)
    both = ends[~np.isnan(ends[..., 0])].reshape(-1, 2, 3)
    middle = (lo + hi) / 2
    at = np.stack([(both[..., 0] - middle[0]) / size + 0.5, (both[..., 2] - middle[2]) / size + 0.5], -1)
    for a, b in np.round(at * (GRID - 1)).astype(int):
        cv2.line(image, tuple(map(int, a)), tuple(map(int, b)), 255, 1)
    outlines, _ = cv2.findContours(image, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
    cv2.drawContours(image, outlines, -1, 255, -1)
    return image


def leg_pairs(mesh) -> List[Pair]:
    """Pairs of feet, left and right of the middle at the same depth; the frontmost first."""
    return _feet(mesh)[0]


def _feet(mesh) -> Tuple[List[Pair], int]:
    """The pairs, and how many feet beside the middle there are at all (in a step, feet do not pair up)."""
    import cv2

    lo, hi, size = _box(mesh)
    tri = np.asarray(mesh.triangles)
    width, length = (hi[0] - lo[0]) / size * GRID, (hi[2] - lo[2]) / size * GRID
    best: List[Pair] = []
    most = 0
    for level in FOOT_LEVELS:
        count, label, stats, centre = cv2.connectedComponentsWithStats(_slice(tri, lo, hi, size, level))
        feet = [(i, centre[i][0] - GRID / 2, centre[i][1]) for i in range(1, count)
                if stats[i, cv2.CC_STAT_AREA] > FOOT_MIN * GRID * GRID]
        left = [f for f in feet if f[1] > SIDEWAYS * width]
        right = [f for f in feet if f[1] < -SIDEWAYS * width]
        most = max(most, len(left) + len(right))
        found = []
        for i, x, z in left:
            match = min(right, key=lambda r: abs(r[1] + x) + abs(r[2] - z), default=None)
            if match is None or abs(match[1] + x) > 0.15 * width or abs(match[2] - z) > 0.12 * length:
                continue
            right.remove(match)
            depth = ((z + match[2]) / 2 - GRID / 2) / length + 0.5
            found.append(Pair(float(depth), level, (label == i, label == match[0])))
        if len(found) > len(best):
            best = found
    return sorted(best, key=lambda p: -p.depth), most


def _leg_faces(mesh, pair: Pair) -> Tuple[np.ndarray, float]:
    """The faces of both legs of a pair, from the feet up to where they meet the body, and that height."""
    import cv2

    lo, hi, size = _box(mesh)
    tri = np.asarray(mesh.triangles)
    middle = tri.mean(1)
    height = (middle[:, 1] - lo[1]) / (hi[1] - lo[1])
    col, row = (np.clip(np.round((((middle[:, a] - (lo[a] + hi[a]) / 2) / size) + 0.5) * (GRID - 1)), 0, GRID - 1).astype(int)
                for a in (0, 2))
    remove = np.zeros(len(tri), bool)
    grow = np.ones((5, 5), np.uint8)
    top = 0.0
    for foot in pair.feet:
        for way in (1, -1):  # up from where the foot was found, then down to the ground
            mask, areas, level = foot, [int(foot.sum())], pair.level
            while 0 <= level <= pair.level + CLIMB:
                near = cv2.dilate(mask.astype(np.uint8), grow) > 0
                remove |= (np.abs(height - level) <= CLIMB_STEP) & near[row, col]
                top = max(top, level)
                level += way * CLIMB_STEP
                count, label = cv2.connectedComponents(_slice(tri, lo, hi, size, max(level, 0.002)))
                over = np.bincount(label[mask], minlength=count)
                over[0] = 0
                if count < 2 or not over.any():
                    break
                mask = label == int(over.argmax())
                area = int(mask.sum())
                if way > 0 and area > MERGED * np.median(areas[-12:]):
                    break
                areas.append(area)
            if way < 0:
                remove |= (height < 0.03) & (cv2.dilate(foot.astype(np.uint8), np.ones((15, 15), np.uint8)) > 0)[row, col]
    return remove, top


def doubled_pair(both, front_only) -> Optional[Pair]:
    """The rear pair of legs of `both` (made from the front and back pictures) when `front_only` (from
    the front photo alone) has one pair and no second; None when there is nothing to correct."""
    pairs = leg_pairs(both)
    if len(pairs) != 2 or pairs[0].depth - pairs[1].depth < APART:
        return None
    single, feet = _feet(front_only)
    if len(single) != 1 or feet != 2:
        return None
    return pairs[1]


def _in_picture(mesh, pair: Pair, picture, side: str) -> float:
    """How much of a pair's feet a side picture (RGBA, `side` "left" or "right") has anything at all at."""
    import cv2

    solid = (np.asarray(picture.convert("RGBA"))[..., 3] > 100).astype(np.uint8)
    rows, cols = np.nonzero(solid)
    if not len(rows):
        return 1.0
    edge = max(1, round(PICTURE_EDGE * max(np.ptp(rows), np.ptp(cols))))
    solid = cv2.dilate(solid, np.ones((2 * edge + 1,) * 2, np.uint8))
    lo, hi, _ = _box(mesh)
    at = (np.asarray(mesh.triangles)[_leg_faces(mesh, pair)[0]].mean(1) - lo) / (hi - lo)
    at = at[at[:, 1] < FOOT_HEIGHT]
    if not len(at):
        return 1.0
    ahead = at[:, 2] if side == "right" else 1 - at[:, 2]  # in the left side's picture the nose points left
    col = np.round(cols.min() + ahead * np.ptp(cols)).astype(int)
    row = np.round(rows.max() - at[:, 1] * np.ptp(rows)).astype(int)
    return float(solid[row, col].mean())


def unseen_pair(mesh, sides) -> Optional[Pair]:
    """The rear pair of legs when the side pictures (name -> RGBA) show the front pair and nothing where
    the rear one stands; None when there is nothing to correct."""
    pairs = leg_pairs(mesh)
    if not sides or len(pairs) != 2 or pairs[0].depth - pairs[1].depth < APART:
        return None
    for side, picture in sides.items():
        front, rear = (_in_picture(mesh, p, picture, side) for p in pairs)
        if front < SHOWN or rear > NOT_SHOWN:
            return None
    return pairs[1]


def side_without(mesh, pair: Pair, color, size: int = 1024):
    """The creature's left side (its nose points left) without that pair, as an RGBA picture."""
    import cv2
    from PIL import Image

    legs, top = _leg_faces(mesh, pair)
    keep = ~legs
    v = np.asarray(mesh.vertices)
    faces = np.asarray(mesh.faces)[keep]
    normal = np.asarray(mesh.face_normals)[keep]
    lo, hi = v.min(0), v.max(0)
    scale = size * 0.8 / max(hi[1] - lo[1], hi[2] - lo[2])
    at = np.stack([size / 2 - (v[:, 2] - (lo[2] + hi[2]) / 2) * scale, size / 2 - (v[:, 1] - (lo[1] + hi[1]) / 2) * scale], 1)
    light = np.array([0.8, 0.5, 0.35]) / np.linalg.norm([0.8, 0.5, 0.35])
    normal = normal * np.where(normal[:, :1] < 0, -1, 1)  # inner walls seen through the gap: like outer ones
    shade = np.clip(np.asarray(color, float)[None] * (0.55 + 0.55 * np.clip(normal @ light, 0, 1))[:, None], 0, 255)
    image = np.zeros((size, size, 4), np.uint8)
    points = np.round(at[faces]).astype(np.int32)
    for i in np.argsort(v[faces][..., 0].mean(1)):
        cv2.fillConvexPoly(image, points[i], (*map(float, shade[i]), 255.0))
    # Crumbs left where a leg was are dropped: only the largest piece stays.
    count, label, stats, _ = cv2.connectedComponentsWithStats((image[..., 3] > 0).astype(np.uint8))
    if count > 2:
        image[label != 1 + int(stats[1:, cv2.CC_STAT_AREA].argmax())] = 0
    if legs.any():
        # The thigh still shows as a bulge on the body: its shading is replaced by what is around it.
        z = np.asarray(mesh.triangles)[legs][..., 2]
        a, b = (size / 2 - (np.percentile(z, q) - (lo[2] + hi[2]) / 2) * scale for q in (98, 2))
        wide = THIGH_WIDER * (b - a)
        rows, cols = np.mgrid[0:size, 0:size]
        ground = size / 2 + (hi[1] - lo[1]) / 2 * scale
        body = image[..., 3] > 0
        hole = ((cols > a - wide) & (cols < b + wide) & (rows > ground - (top + THIGH) * (hi[1] - lo[1]) * scale)).astype(np.float32)
        around = (body & (hole == 0)).astype(np.float32)
        blur = lambda im: cv2.GaussianBlur(im, (0, 0), size / 30)
        rgb = image[..., :3].astype(np.float32)
        fill = blur(rgb * around[..., None]) / np.maximum(blur(around), 1e-4)[..., None]
        soft = cv2.GaussianBlur(hole, (0, 0), size / 128)[..., None]
        image[..., :3] = np.where(body[..., None], np.clip(rgb * (1 - soft) + fill * soft, 0, 255), 0).astype(np.uint8)
    return Image.fromarray(image)
