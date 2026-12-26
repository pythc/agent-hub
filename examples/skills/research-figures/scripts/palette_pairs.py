"""Pairwise palette diagnostic. Adapted from academic-figure-skill/tools/validate_palette.py.

Copyright (c) 2026 Hao Liu. MIT license in ../third_party/academic-figure/LICENSE.
Full-severity Machado matrices and OKLab constants as in the upstream implementation.
"""
from itertools import combinations

import numpy as np
from matplotlib.colors import to_rgba

CVD = {
    "protanopia": np.array([
        [0.152286, 1.052583, -0.204868],
        [0.114503, 0.786281, 0.099216],
        [-0.003882, -0.048116, 1.051998],
    ]),
    "deuteranopia": np.array([
        [0.367322, 0.860646, -0.227968],
        [0.280085, 0.672501, 0.047413],
        [-0.011820, 0.042940, 0.968881],
    ]),
    "tritanopia": np.array([
        [1.255528, -0.076749, -0.178779],
        [-0.078411, 0.930809, 0.147602],
        [0.004733, 0.691367, 0.303900],
    ]),
}

M1 = np.array([
    [0.4122214708, 0.5363325363, 0.0514459929],
    [0.2119034982, 0.6806995451, 0.1073969566],
    [0.0883024619, 0.2817188376, 0.6299787005],
])
M2 = np.array([
    [0.2104542553, 0.7936177850, -0.0040720468],
    [1.9779984951, -2.4285922050, 0.4505937099],
    [0.0259040371, 0.7827717662, -0.8086757660],
])

def _lab(linear, transform):
    rgb = np.clip(transform @ linear, 0, 1)
    return M2 @ np.cbrt(M1 @ rgb)


def palette_pairs(colors, background="white"):
    """Rank each distinct series pair by its smallest simulated OKLab distance ×100.

    Accept named Matplotlib colors or an ordered iterable. Composite alpha in sRGB
    onto a single opaque background. A diagnostic for flat marks, not a pass/fail test.
    """
    base = np.array(to_rgba(background))
    if base[3] != 1:
        raise ValueError("Use an opaque background")
    pairs = colors.items() if hasattr(colors, "items") else enumerate(colors)
    entries = []
    modes = {"standard": np.eye(3), **CVD}
    for key, color in pairs:
        rgba = np.array(to_rgba(color))
        rgb = rgba[:3] * rgba[3] + base[:3] * (1 - rgba[3])
        linear = np.where(rgb <= .04045, rgb / 12.92, ((rgb + .055) / 1.055) ** 2.4)
        entries.append((str(key), {mode: _lab(linear, m) for mode, m in modes.items()}))
    rows = []
    for (a, first), (b, second) in combinations(entries, 2):
        distances = {m: 100 * float(np.linalg.norm(first[m] - second[m])) for m in modes}
        mode = min(distances, key=distances.get)
        rows.append(dict(pair=[a, b], mode=mode, distance=round(distances[mode], 5),
                         standard=round(distances["standard"], 5)))
    return sorted(rows, key=lambda r: r["distance"])
