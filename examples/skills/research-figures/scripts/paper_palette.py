"""Paper palettes independent of chart type and font. No rcParams or file changes."""

# First pair is designed for small labels on white. Use shapes and direct labels too.
SCHEMES = {
    "harbor": ("#244D73", "#B04F29", "#247667", "#735689", "#88691E", "#48515F"),
    "pine": ("#004938", "#A24F79", "#516FA0", "#91531A", "#544982", "#505C61"),
    "iris": ("#554088", "#137968", "#B74B38", "#486B90", "#856711", "#4D5059"),
    "garnet": ("#922F49", "#386E93", "#457045", "#99581B", "#66518E", "#42505B"),
    "ochre": ("#78450A", "#18788B", "#974964", "#615099", "#53713F", "#424956"),
    "graphite": ("#222222", "#717171", "#454545", "#5C5C5C", "#333333", "#686868"),
}
PAPER_FACE = "STIXGeneral"  # Matplotlib includes regular and math glyphs.


def regular_type():
    """Use the same normal weights for panel titles, axes, ticks and figure labels."""
    return {
        "font.weight": "normal",
        "axes.titleweight": "normal",
        "axes.labelweight": "normal",
        "figure.titleweight": "normal",
        "figure.labelweight": "normal",
        "mathtext.fontset": "stix",
    }


def series_colors(palette, fallback):
    """Preserve the chart's existing cycle unless a named palette is requested."""
    if palette is None:
        return fallback
    if not isinstance(palette, str) or palette not in SCHEMES:
        raise ValueError("Available palettes: " + ", ".join(SCHEMES))
    return SCHEMES[palette]


def continuous(palette, *, centered=False):
    """Scalar data require ordered colors. The caller provides normalization."""
    from matplotlib import colormaps
    from matplotlib.colors import LinearSegmentedColormap

    if palette is None:
        return colormaps["BrBG" if centered else "Blues"]
    first, second = series_colors(palette, ())[:2]
    if centered and palette != "graphite":
        # Match the endpoints of the negative and positive arms to a neutral center.
        stops = [second, "#FAFAFA", first]
    else:
        # A single ramp keeps zeros between light negatives and dark positives in print.
        stops = ["#FAFAFA", first]
    return LinearSegmentedColormap.from_list(palette, stops, N=257)
