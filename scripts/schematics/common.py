"""Shared helpers for UHAC-24 schematic sheets (schemdraw 0.23)."""
import schemdraw
import schemdraw.elements as elm

# Palette (wire/net colors - functional drafting colors)
WIRE = '#1F2937'      # signal
V48 = '#B91C1C'       # +48V phantom
V15P = '#B45309'      # +15V
V15N = '#0F766E'      # -15V
V5D = '#6D28D9'       # +5V digital
V5R = '#4D7C0F'       # +5V relay
V33A = '#15803D'      # 3.3V analog
V33D = '#64748B'      # 3.3V digital
NOTE_C = '#475569'    # notes


def begin(unit=2.6, fontsize=9.5):
    d = schemdraw.Drawing(show=False)
    d.config(unit=unit, fontsize=fontsize, lw=1.4, color=WIRE)
    return d


def _add(d, el):
    """Add element with neutral rotation (up-arrows leave d.theta=90)."""
    d.theta = 0
    d += el
    return el


def rect(d, xy0, xy1, fill=None, lw=1.6, color='#111827', ls=None):
    # anchor at origin so corner1/corner2 are absolute drawing coords
    r = elm.Rect(corner1=xy0, corner2=xy1, fill=fill, lw=lw, color=color).at((0, 0))
    if ls:
        r = r.linestyle(ls)
    return _add(d, r)


def titleblock(d, title, sheet_no, total=7, rev='A'):
    """Draw title block; call AFTER content is placed."""
    bbox = d.get_bbox()
    x0, y0 = bbox.xmin, bbox.ymin
    w, h = 7.0, 1.7
    tx, ty = x0 + 0.1, y0 - h - 0.55
    rect(d, (tx, ty), (tx + w, ty + h), fill='#FFFFFF', lw=1.4, color='#111827')
    rect(d, (tx, ty + 1.15), (tx + w, ty + 1.15), fill=None, lw=1.0, color='#111827')
    rect(d, (tx, ty + 0.60), (tx + w, ty + 0.60), fill=None, lw=1.0, color='#111827')
    rect(d, (tx + 5.05, ty), (tx + 5.05, ty + 1.15), fill=None, lw=1.0, color='#111827')
    note(d, (tx + 0.15, ty + 1.38), 'UHAC-24  24-CH USB AUDIO INTERFACE', 8.5, '#111827')
    note(d, (tx + 0.15, ty + 0.88), title, 8, '#111827')
    note(d, (tx + 5.2, ty + 0.95), 'SHEET {} OF {}'.format(sheet_no, total), 7.5, '#111827')
    note(d, (tx + 5.2, ty + 0.72), 'REV {}'.format(rev), 7.5, '#111827')
    note(d, (tx + 0.15, ty + 0.30), 'PRELIMINARY - verify IC pin numbers vs datasheet revs', 6.5, '#64748B')
    return d


def note(d, at, text, fontsize=8.5, color=NOTE_C, halign='left'):
    return _add(d, elm.Label().at(at).label(text, fontsize=fontsize, color=color, halign=halign))


def flag(d, at, label, color, up=True, fontsize=8.5):
    """Power flag: short line + label at a point."""
    dy = 0.35 if up else -0.35
    _add(d, elm.Line().at(at).to((at[0], at[1] + dy)).color(color).linewidth(1.6))
    return _add(d, elm.Label().at((at[0], at[1] + dy + (0.13 if up else -0.13))).label(
        label, fontsize=fontsize, color=color, halign='center'))


def net_left(d, at, label, color=WIRE, fontsize=8.5):
    _add(d, elm.Line().at(at).to((at[0] - 0.45, at[1])).color(color).linewidth(1.6))
    return _add(d, elm.Label().at((at[0] - 0.52, at[1])).label(label, fontsize=fontsize, color=color, halign='right'))


def net_right(d, at, label, color=WIRE, fontsize=8.5):
    _add(d, elm.Line().at(at).to((at[0] + 0.45, at[1])).color(color).linewidth(1.6))
    return _add(d, elm.Label().at((at[0] + 0.52, at[1])).label(label, fontsize=fontsize, color=color, halign='left'))


def icbox(d, x, y, w, h, label, left=(), right=(), top=(), bottom=(), lblsize=8.5, pinsize=7):
    """IC box with pins at explicit drawing coordinates.
    left/right entries: (name, y); top/bottom entries: (name, x)."""
    pins = []
    for name, cy in left:
        pos = (cy - (y + 0.5)) / (h - 1.0) if h > 1 else 0.5
        pins.append(elm.IcPin(name=name, side='left', pos=max(0.0, min(1.0, pos)), pinlblsize=pinsize))
    for name, cy in right:
        pos = (cy - (y + 0.5)) / (h - 1.0) if h > 1 else 0.5
        pins.append(elm.IcPin(name=name, side='right', pos=max(0.0, min(1.0, pos)), pinlblsize=pinsize))
    for name, cx in top:
        pos = (cx - (x + 0.5)) / (w - 1.0) if w > 1 else 0.5
        pins.append(elm.IcPin(name=name, side='top', pos=max(0.0, min(1.0, pos)), pinlblsize=pinsize))
    for name, cx in bottom:
        pos = (cx - (x + 0.5)) / (w - 1.0) if w > 1 else 0.5
        pins.append(elm.IcPin(name=name, side='bottom', pos=max(0.0, min(1.0, pos)), pinlblsize=pinsize))
    ic = elm.Ic(size=(w, h), pins=pins, lblsize=lblsize).at((x, y))
    d.theta = 0
    d += ic
    return ic


def wire(d, a, b, color=WIRE, lw=1.4):
    d.theta = 0
    d += elm.Line().at(a).to(b).color(color).linewidth(lw)
    return b


def dot(d, at, color=WIRE):
    d.theta = 0
    d += elm.Dot().at(at).color(color)
    return at


def res(d, a, b, ref, val, color=WIRE, lfs=7.5):
    d.theta = 0
    r = elm.RBox().at(a).to(b).color(color)
    if abs(a[0] - b[0]) < 1e-6:  # vertical
        r = r.label(ref, fontsize=lfs, loc='left').label(val, fontsize=lfs, loc='right')
    else:
        r = r.label(ref, fontsize=lfs, loc='top').label(val, fontsize=lfs, loc='bottom')
    d += r
    return b


def cap(d, a, b, ref, val, color=WIRE, lfs=7.5, pol=False):
    d.theta = 0
    c = (elm.Capacitor2() if pol else elm.Capacitor()).at(a).to(b).color(color)
    if abs(a[0] - b[0]) < 1e-6:  # vertical
        c = c.label(ref, fontsize=lfs, loc='left').label(val, fontsize=lfs, loc='right')
    else:
        c = c.label(ref, fontsize=lfs, loc='top').label(val, fontsize=lfs, loc='bottom')
    d += c
    return b


def sw(d, a, b, ref, color=WIRE, lfs=7.5):
    d.theta = 0
    s = elm.Switch().at(a).to(b).color(color).label(ref, fontsize=lfs, loc='top')
    d += s
    return b


def gnd(d, at, color=WIRE, chassis=False):
    d.theta = 0
    g = elm.GroundChassis().at(at) if chassis else elm.Ground().at(at)
    d += g.color(color)
    return at
