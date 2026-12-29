"""Optional illustrated method figures. Canvas units run right and down from (0, 0).
Labels and strokes scale together at final paper width. No pyplot state or source data.
"""

import warnings
from itertools import combinations
from math import hypot, isfinite
from pathlib import Path
from typing import ClassVar

from matplotlib import rc_context
from matplotlib.backends.backend_agg import FigureCanvasAgg
from matplotlib.figure import Figure
from matplotlib.patches import Circle, FancyBboxPatch, PathPatch
from matplotlib.path import Path as DrawPath
from paper_palette import PAPER_FACE, SCHEMES, series_colors


class FigureOne:
    """A paired paths, B baseline and expanded method, C compact stages.
    Subclass or draw directly on ax. All drawing calls use insertion order.
    """

    SIZES: ClassVar = {"A": (480, 456, 100), "B": (800, 402, 174), "C": (480, 454, 100)}

    def __init__(
        self, layout, width_mm=None, palette="harbor", *, font=PAPER_FACE, height=None
    ):
        if layout not in self.SIZES:
            raise ValueError("Choose Figure 1 layout A, B or C")
        self._tabs = []
        self.layout = layout
        self.w, h, default_width = self.SIZES[layout]
        self.h = h if height is None else height
        self.width_mm = default_width if width_mm is None else width_mm
        if not all(isfinite(v) and v > 0 for v in (self.width_mm, self.h)):
            raise ValueError("Positive finite dimensions required")
        self.pt = self.width_mm / 25.4 * 72 / self.w
        self.font = font
        self.fig = Figure(
            figsize=(self.width_mm / 25.4, self.width_mm / 25.4 * self.h / self.w),
            dpi=180,
            layout="none",
            facecolor="white",
        )
        FigureCanvasAgg(self.fig)
        self.ax = self.fig.add_axes([0, 0, 1, 1], xlim=(0, self.w), ylim=(self.h, 0))
        self.ax.set_axis_off()
        self.ax.set_autoscale_on(False)
        one, two, jade, violet, gold, muted = series_colors(palette, SCHEMES["harbor"])
        self.inks = {
            "ink": "#223349",
            "one": one,
            "two": two,
            "jade": jade,
            "violet": violet,
            "gold": gold,
            "muted": muted,
            "paper": "#ffffff",
            "sun": "#FFD376",
            "peach": "#FFD6B2",
            "hair": "#524044",
            "mint": "#92E1DD",
        }
        if palette == "graphite":
            self.inks.update(
                ink="#202020",
                sun="#BCBCBC",
                peach="#DFDFDF",
                hair="#4A4A4A",
                mint="#EEEEEE",
            )

    def col(self, c):
        return self.inks.get(c, c) if c else "none"

    def tint(self, c, t):
        return "#" + "".join(
            f"{round(255 + (b - 255) * t):02X}" for b in bytes.fromhex(self.col(c)[1:])
        )

    def _draw(self, patch, fill, stroke, sw, dash=None):
        patch.set(
            facecolor=self.col(fill),
            edgecolor=self.col(stroke),
            lw=sw * self.pt,
            capstyle="round",
            joinstyle="round",
            clip_on=False,
            zorder=1,
        )
        if dash:
            with rc_context({"lines.scale_dashes": False}):
                patch.set_linestyle((0, tuple(v * self.pt for v in dash)))
        return self.ax.add_patch(patch)

    def rect(self, x, y, w, h, r=0, fill="paper", stroke=None, sw=0, dash=None):
        if min(w, h, r) < 0:
            raise ValueError("Negative box dimension")
        box = FancyBboxPatch(
            (x, y), w, h, boxstyle=f"round,pad=0,rounding_size={min(r, w / 2, h / 2)}"
        )
        return self._draw(box, fill, stroke, sw, dash)

    def circle(self, x, y, r, fill="paper", stroke=None, sw=0):
        return self._draw(Circle((x, y), r), fill, stroke, sw)

    def shape(self, cmds, stroke=None, sw=0, fill=None, dash=None):
        codes = []
        vertices = []
        for cmd, *args in cmds:
            if cmd == "Z":
                args = [0, 0]
            code = {
                "M": DrawPath.MOVETO,
                "L": DrawPath.LINETO,
                "C": DrawPath.CURVE4,
                "Z": DrawPath.CLOSEPOLY,
            }[cmd]
            count = 3 if cmd == "C" else 1
            if len(args) != count * 2:
                raise ValueError("Invalid path coordinates")
            codes.extend([code] * count)
            vertices.extend(zip(args[::2], args[1::2]))
        return self._draw(PathPatch(DrawPath(vertices, codes)), fill, stroke, sw, dash)

    def text(self, x, y, s, fs=15, c="ink", align="middle", it=False):
        return self.ax.text(
            x,
            y,
            str(s),
            fontsize=self.pt * fs,
            fontfamily=self.font,
            color=self.col(c),
            weight="normal",
            style="italic" if it else "normal",
            ha={"start": "left", "middle": "center", "end": "right"}[align],
            va="center",
            zorder=1,
            clip_on=False,
            parse_math=False,
            usetex=False,
        )

    @classmethod
    def compact_b(
        cls,
        heights=(82, 110, 86),
        *,
        width_mm=174,
        palette="harbor",
        font=PAPER_FACE,
        dashed=True,
    ):
        """Draw the B margins, baseline and mechanism regions at content height.

        Return the canvas and (x, y, width, height) for each open region.
        Leave the 90-unit spine and all operation-specific artwork to the author.
        """
        heights = tuple(heights)
        if not heights or any(not isfinite(h) or h <= 0 for h in heights):
            raise ValueError("Provide positive, finite heights for B regions")
        y = 38
        gap = 8
        height = y + sum(heights) + gap * (len(heights) - 1) + 12
        f = cls("B", width_mm, palette, font=font, height=height)
        for x, w in [(5, 212), (226, 569)]:
            f.rect(x, 29, w, height - 34, 13, None, f.tint("muted", 0.77), 1, (4, 3))
        zones = []
        colors = ("jade", "one", "two", "violet", "gold")
        for i, h in enumerate(heights):
            c = colors[i % len(colors)]
            zone = (316, y, 470, h)
            zones.append(zone)
            f.rect(
                *zone,
                11,
                f.tint(c, 0.094),
                f.tint(c, 0.80),
                1,
                (3.2, 2.6) if dashed else None,
            )
            y += h + gap
        return f, zones

    def frame(self, labels):
        """Optional reference geometry. Returns (x,y,w,h) for each main region.
        A leaves space for a task, B for a baseline and spine, C for task and spine.
        """
        if self.h != self.SIZES[self.layout][1]:
            raise ValueError("Draw custom panels for a custom height")
        if self.layout == "A":
            zones = [(6, 62, 224, 388), (250, 62, 224, 388)]
            for (x, y, w, h), c, title in zip(
                zones, ("two", "one"), labels, strict=True
            ):
                self.rect(x, y, w, h, 13, "paper", c, 1.4)
                self.tab(x, y, 137, 27, c, title)
        else:
            if self.layout == "B":
                self.rect(5, 34, 222, 362, 14, None, "muted", 1, (4, 3))
                self.rect(239, 34, 556, 362, 14, None, "muted", 1, (4, 3))
                zones = [(366, 44, 418, 106), (366, 161, 418, 115), (366, 287, 418, 98)]
            else:
                zones = [(81, 76, 392, 113), (81, 201, 392, 132), (81, 345, 392, 103)]
            for (x, y, w, h), c, title in zip(
                zones, ("jade", "one", "two"), labels, strict=True
            ):
                dashed = self.layout == "B"
                self.rect(
                    x,
                    y,
                    w,
                    h,
                    11,
                    self.tint(c, 0.102),
                    self.tint(c, 0.86),
                    1.1,
                    (3, 3) if dashed else None,
                )
                if dashed:
                    self.text(x + 12, y + 16, title, 16, c, "start", True)
                else:
                    self.tab(x, y, 150, 26, c, title)
        return zones

    def review(self, min_pt=7):
        """Geometric prompts for manual review, not a readability or fidelity score."""
        with warnings.catch_warnings(record=True) as messages:
            warnings.filterwarnings("always", message="Glyph .*missing from font")
            self.fig.canvas.draw()
        renderer = self.fig.canvas.get_renderer()
        issues = []
        for item in messages:
            message = str(item.message)
            if message.startswith("Glyph ") and "missing from font" in message:
                if message not in issues:
                    issues.append(message)
            else:
                warnings.warn_explicit(
                    item.message, item.category, item.filename, item.lineno
                )
        spans = []
        texts = list(self.ax.texts)
        for i, item in enumerate([*texts, *self.ax.patches]):
            if not item.get_visible():
                continue
            bounds = item.get_window_extent(renderer)
            name = f"shape {i}"
            if i < len(texts):
                name = item.get_text()
                if item.get_fontsize() < min_pt:
                    issues.append(f"{name} is {item.get_fontsize():.2f} pt")
                spans.append((name, bounds))
            if not all(self.fig.bbox.contains(*v) for v in bounds.get_points()):
                issues.append(f"{name} extends outside page")
        for (a, r), (b, s) in combinations(spans, 2):
            if r.fully_overlaps(s):
                issues.append(f"Check label overlap {a!r} / {b!r}")
        for label, box in self._tabs:
            if label.axes is self.ax and label.get_visible():
                area = box.get_window_extent(renderer)
                if not all(
                    area.contains(*v)
                    for v in label.get_window_extent(renderer).get_points()
                ):
                    issues.append(f"Title extends outside tab {label.get_text()!r}")
        return issues

    def save(self, directory):
        """Use a fresh directory. Render a proof at 180 dpi and both vector files."""
        out = Path(directory)
        out.mkdir(parents=True, exist_ok=False)
        issues = self.review()
        with rc_context(
            {
                "pdf.fonttype": 42,
                "svg.fonttype": "path",
                "savefig.bbox": None,
                "savefig.transparent": False,
            }
        ):
            for ext in ("pdf", "svg", "png"):
                self.fig.savefig(out / ("figure." + ext), dpi=360)
            self.fig.savefig(out / "proof.png", dpi=180)
        return issues

    def poly(self, points, stroke="ink", sw=1.45, fill=None, close=False, dash=None):
        self.shape(
            [("M", *points[0])]
            + [("L", *v) for v in points[1:]]
            + ([("Z",)] if close else []),
            stroke,
            sw,
            fill,
            dash,
        )

    def line(self, x1, y1, x2, y2, c="ink", sw=1.45, dash=None):
        self.poly([(x1, y1), (x2, y2)], c, sw, dash=dash)

    def head(self, x, y, dx, dy, c="ink", size=6):
        seg = hypot(dx, dy)
        if not seg:
            raise ValueError("Arrow direction is undefined")
        dx *= size / seg
        dy *= size / seg
        self.poly(
            [
                (x, y),
                (x - dx + dy * 0.51, y - dy - dx * 0.51),
                (x - dx - dy * 0.51, y - dy + dx * 0.51),
            ],
            None,
            0,
            c,
            True,
        )

    def arrow(self, x1, y1, x2, y2, c="ink", sw=1.45, size=6):
        d = hypot(x2 - x1, y2 - y1)
        if d <= size:
            raise ValueError("Shorten the arrowhead")
        self.line(
            x1,
            y1,
            x2 - (x2 - x1) * size * 0.68 / d,
            y2 - (y2 - y1) * size * 0.68 / d,
            c,
            sw,
        )
        self.head(x2, y2, x2 - x1, y2 - y1, c, size)

    def mid(self, x, y, w, h, c="one", bg="paper", r=7, sw=1):
        self.rect(x - w / 2, y - h / 2, w, h, r, bg, c, sw)

    def bubble(self, x, y, w, h, c, side=-1):
        self.mid(x, y, w, h, c, "paper", 8, 1.1)
        e = x + side * w / 2
        self.poly([(e, y - 3), (e + side * 10, y + 7), (e, y + 4.8)], c, 1.15, "paper")
        self.line(e, y - 1.6, e, y + 3.7, "paper", 1.7)

    def disk(self, x, y, r, c, edge="ink", stroke=1):
        self.circle(x, y, r, c, edge, stroke)

    def ok(self, x, y, r=6.5, c="jade"):
        self.circle(x, y, r, c, "paper", 1)
        self.poly(
            [
                (x - 0.47 * r, y),
                (x - 0.14 * r, y + 0.33 * r),
                (x + 0.44 * r, y - 0.35 * r),
            ],
            "paper",
            1.55,
        )

    def bent(self, x1, y1, x2, y2, c="ink", up=False, sw=1.5, ar=6, dash=None):
        if up:
            sg = 1 if y1 < y2 else -1
            cmds = [
                ("M", x1, y1),
                (
                    "C",
                    x1,
                    (y1 + y2) * 0.5,
                    x2,
                    (y1 + y2) * 0.5,
                    x2,
                    y2 - sg * ar * 0.67,
                ),
            ]
            direc = (0, sg)
        else:
            sg = 1 if x1 < x2 else -1
            cmds = [
                ("M", x1, y1),
                (
                    "C",
                    (x1 + x2) * 0.5,
                    y1,
                    (x1 + x2) * 0.5,
                    y2,
                    x2 - sg * ar * 0.67,
                    y2,
                ),
            ]
            direc = (sg, 0)
        self.shape(cmds, c, sw, dash=dash)
        if ar:
            self.head(x2, y2, *direc, c, ar)

    def wedge(self, x, y, c="two", s=1, down=False):
        pts = [(-13, -4), (1, -4), (1, -9), (13, 0), (1, 9), (1, 4), (-13, 4)]
        pts = [(x + (b if down else a) * s, y + (a if down else b) * s) for a, b in pts]
        self.poly(pts, self.tint(c, 0.87), 0.8, self.tint(c, 0.51), True)

    def tab(self, x, y, w, h, c, txt, size=16):
        box = self.shape(
            [
                ("M", x, y + 12),
                ("C", x, y + 4, x + 4, y, x + 12, y),
                ("L", x + w, y),
                ("L", x + w, y + h - 11),
                ("C", x + w, y + h - 4, x + w - 4, y + h, x + w - 11, y + h),
                ("L", x, y + h),
                ("Z",),
            ],
            None,
            0,
            c,
        )
        label = self.text(x + w * 0.5, y + h * 0.49, txt, size, "paper")
        self._tabs.append((label, box))

    def avatar(self, x, y, c="one", name="", s=1):
        # A small mechanical assistant. Badge and antenna are independent of colour.
        def square(a, b, w, h, r, fill, stroke="ink", lw=1.15):
            self.rect(
                x + s * (a - w / 2),
                y + s * (b - h / 2),
                s * w,
                s * h,
                s * r,
                fill,
                stroke,
                s * lw,
            )

        def seg(a, b, d, e, w=1.3, cc="ink"):
            self.line(x + s * a, y + s * b, x + s * d, y + s * e, cc, s * w)

        def dot(a, b, r, cc):
            self.disk(x + a * s, y + b * s, s * r, cc, "ink", 1.05 * s)

        seg(0, -21, 0, -14)
        dot(0, -21, 2.5, self.tint(c, 0.71))
        square(0, 8, 10, 7, 1.5, self.tint(c, 0.42))
        for sign in [-1, 1]:
            square(16.4 * sign, -3, 5.6, 9.4, 2.5, self.tint(c, 0.64))
            square(12.8 * sign, 16, 6.1, 11.5, 2.9, self.tint(c, 0.55))
        square(0, 16.5, 23, 16.5, 5, self.tint(c, 0.33))
        square(0, 16.2, 18.6, 13.5, 3.9, "paper", None, 0)
        square(0, -4.4, 31.4, 23, 7, self.tint(c, 0.46))
        square(0, -5.9, 28.4, 18.5, 6, "paper", None, 0)
        square(0, -4.7, 23, 11.3, 5, "ink", None, 0)
        for sign in (-1, 1):
            square(5.5 * sign, -4.6, 3.0, 5.6, 1.5, "mint", None, 0)
        seg(-2.5, 3, 2.5, 3, 1.2, c)
        if name:
            self.text(x, y + 16.55 * s, name, max(13.8 * s, 12.7), c)
        else:
            seg(-5.2, 16, 5.2, 16, 1, c)
            seg(0, 13, 0, 16, 1, c)
            for a, b in [(0, 13), (-5.2, 17.5), (5.2, 17.5)]:
                self.circle(x + s * a, y + s * b, 1.5 * s, c)

    def person(self, x, y, c="one", s=1, laptop=False):
        # Vector researcher portrait with glasses and a notebook.
        def xy(a, b):
            return x + s * a, y + s * b

        def rr(a, b, w, h, r, f, stroke="ink", lw=1.2):
            self.mid(*xy(a, b), w * s, h * s, stroke, f, r * s, lw * s)

        def seg(a, b, d, e, cc="ink", w=1.2):
            self.line(*xy(a, b), *xy(d, e), cc, w * s)

        def path(points, fill, edge="ink"):
            self.shape(
                [
                    (
                        op,
                        *sum(
                            (xy(*coords[z : z + 2]) for z in range(0, len(coords), 2)),
                            (),
                        ),
                    )
                    for op, *coords in points
                ],
                edge,
                1.25 * s,
                fill,
            )

        path(
            [
                ("M", -18, 19),
                ("L", -17, 14),
                ("C", -17, 4, 17, 4, 17, 14),
                ("L", 18, 19),
                ("Z",),
            ],
            self.tint(c, 0.57),
        )
        rr(0, 6, 8, 10, 3, "peach")
        for q in [-1, 1]:
            seg(q * 12, 15, q * 12, 19)
            self.disk(*xy(11 * q, -3), 3 * s, "peach", "ink", s)
        rr(0, -6, 22, 26, 10, "peach")
        path(
            [
                ("M", -11, -4),
                ("C", -18, -14, -9, -20, -6, -19),
                ("C", 1, -25, 8, -19, 12, -20),
                ("C", 16, -13, 12, -9, 11, -6),
                ("L", 8, -11),
                ("C", 2, -7, -3, -12, -7, -10),
                ("Z",),
            ],
            "hair",
        )
        seg(-9, -4, 9, -4)
        for q in [-1, 1]:
            rr(5 * q, -4, 7, 5.4, 2.2, "paper")
            self.circle(*xy(5 * q + 0.7, -4), 1 * s, "ink")
        seg(-1, 2, 2, 2)
        if laptop:
            rr(7, 13, 27, 17, 2.1, self.tint("one", 0.15))
            self.circle(*xy(7, 12), 2 * s, "one")
            rr(7, 21, 33, 3, 1.3, self.tint("one", 0.36))

    def page(self, x, y, c="one", s=1, stamp=False):
        def p(a, b):
            return (x + a * s, y + b * s)

        self.poly(
            [p(-9, -12), p(3, -12), p(9, -6), p(9, 12), p(-9, 12)],
            "ink",
            1 * s,
            "paper",
            True,
        )
        self.poly(
            [p(3, -12), p(3, -6), p(9, -6)], "ink", 0.8 * s, self.tint(c, 0.44), True
        )
        for yy, ww in [(-4, 1), (0, 5), (4, 5), (8, 1)]:
            self.line(*p(-5.4, yy), *p(ww, yy), c, s * 1.15)
        if stamp:
            self.ok(*p(7, 8), 6.9 * s)

    def ledger(self, x, y, s=1, c="one", tag=""):
        w = 17 * s
        for i in [2, 1, 0]:
            h = y + (i - 1) * 10 * s
            self.shape(
                [
                    ("M", x - w, h - 5 * s),
                    ("L", x - w, h + 3 * s),
                    ("C", x - w, h + 10 * s, x + w, h + 10 * s, x + w, h + 3 * s),
                    ("L", x + w, h - 5 * s),
                    ("Z",),
                ],
                "ink",
                1.13 * s,
                self.tint(c, 0.21 + i * 0.112),
            )
            for m in range(2):
                self.circle(x - w + (4.9 + m * 3.4) * s, h + 3.8 * s, 1 * s, "ink")
        h = y - 15 * s
        self.shape(
            [
                ("M", x - w, h),
                ("C", x - w, h - 6.8 * s, x + w, h - 6.8 * s, x + w, h),
                ("C", x + w, h + 6.8 * s, x - w, h + 6.8 * s, x - w, h),
                ("Z",),
            ],
            "ink",
            1.13 * s,
            self.tint(c, 0.09),
        )
        if tag:
            self.mid(x + 11 * s, y + 9 * s, s * 25, s * 17, "ink", "sun", 3 * s, 1 * s)
            self.text(x + 11 * s, y + 9 * s, tag, 13.7 * s, "ink")

    def shield(self, x, y, s=1):
        self.shape(
            [
                ("M", x - 9 * s, y - 7 * s),
                ("L", x, y - 10 * s),
                ("L", x + 9 * s, y - 7 * s),
                ("C", x + 9 * s, y + 4 * s, x + 7 * s, y + 7 * s, x, y + 11 * s),
                ("C", x - 7 * s, y + 7 * s, x - 9 * s, y + 4 * s, x - 9 * s, y - 7 * s),
                ("Z",),
            ],
            "jade",
            1.1 * s,
            self.tint("jade", 0.19),
        )
        self.poly(
            [(x - 4 * s, y), (x - 1 * s, y + 3 * s), (x + 4 * s, y - 3.3 * s)],
            "jade",
            2 * s,
        )

    def lens(self, x, y, c="one", s=1):
        self.line(x + 6 * s, y + 6 * s, x + 14 * s, y + 14 * s, "ink", 5.7 * s)
        self.line(x + 6 * s, y + 6 * s, x + 14 * s, y + 14 * s, "sun", 3.3 * s)
        self.disk(x, y, 10 * s, "paper", "ink", 1.15 * s)
        self.circle(x, y, 7.9 * s, self.tint(c, 0.23))
        self.shape(
            [
                ("M", x - 5.5 * s, y - 1 * s),
                (
                    "C",
                    x - 5.3 * s,
                    y - 3 * s,
                    x - 3 * s,
                    y - 5 * s,
                    x - 1 * s,
                    y - 5.4 * s,
                ),
            ],
            "paper",
            1.65 * s,
        )

    def files(self, x, y, c="one", s=1):
        for z in range(3):
            dx = (z - 1) * 4 * s
            self.page(x + dx, y - dx * 0.7, c, s)

    def clip(self, x, y, c="one", s=1):
        self.mid(x, y, 27 * s, 31 * s, "ink", self.tint(c, 0.55), 3 * s, 1.25 * s)
        self.mid(x, y, 21 * s, 26 * s, "ink", "paper", 1.4 * s, 0.85 * s)
        self.mid(x, y - 14 * s, 13 * s, 6 * s, "ink", "sun", 1.8 * s, s)
        self.disk(x, y - 17 * s, 2.3 * s, "sun", "ink", s)
        for i in (-1, 0, 1):
            yy = y + i * 6.5 * s + s
            self.poly(
                [
                    (x - 8 * s, yy),
                    (x - 6.7 * s, yy + 1.3 * s),
                    (x - 4.5 * s, yy - 1.5 * s),
                ],
                "jade",
                1.35 * s,
            )
            self.line(x - 1.5 * s, yy, x + 7 * s, yy, "ink", 1 * s)
        self.line(x + 4 * s, y + 8 * s, x + 18 * s, y - 5 * s, "ink", 5 * s)
        self.line(x + 4 * s, y + 8 * s, x + 18 * s, y - 5 * s, "sun", 3 * s)

    def cloud(self, x, y, w, h, c):
        def point(i, j):
            return x + i * w / 100, y + j * h / 100

        path = [("M", *point(-35, 29))]
        for vals in [
            (-55, 23, -54, -11, -36, -16),
            (-34, -30, -26, -36, -16, -35),
            (-8, -57, 18, -55, 24, -30),
            (43, -31, 42, -16, 42, -8),
            (59, 12, 45, 38, 26, 35),
            (19, 57, -7, 51, -13, 41),
            (-22, 51, -38, 45, -35, 29),
        ]:
            path.append(("C", *point(*vals[:2]), *point(*vals[2:4]), *point(*vals[4:])))
        self.shape(path, self.tint(c, 0.72), 1.5, self.tint(c, 0.087))

    def folder(self, x, y, c, s=1):
        def pt(u, v):
            return (x + u * s, y + v * s)

        self.poly(
            [
                pt(-20, -12),
                pt(-19, -15),
                pt(-6, -15),
                pt(-3, -11),
                pt(17, -11),
                pt(17, 13),
                pt(-20, 13),
            ],
            "ink",
            1.05 * s,
            self.tint(c, 0.48),
            True,
        )
        for k in range(3):
            self.mid(
                x + (k - 1) * s,
                y + (-4 + 3 * k) * s,
                29 * s,
                18 * s,
                "ink",
                "paper",
                1.4 * s,
                0.78 * s,
            )
        self.poly(
            [pt(-20, 15), pt(-15, -5), pt(22, -5), pt(18, 15)],
            "ink",
            1.16 * s,
            "sun",
            True,
        )
        self.mid(x - 5 * s, y + 2 * s, 11 * s, 5.4 * s, None, "paper", 1.25 * s, 0)
        self.lens(x + 15 * s, y + 8 * s, c, 0.78 * s)
