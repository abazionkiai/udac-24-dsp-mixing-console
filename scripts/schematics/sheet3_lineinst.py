"""UHAC-24 Sheet 3: LINE/INST-4 quad card (channel 1 of 4, x4 cards = CH 9-24)."""
from pathlib import Path
import sys
_HERE = Path(__file__).resolve().parent
_OUT = _HERE.parents[1] / 'public' / 'hardware'
_OUT.mkdir(parents=True, exist_ok=True)
sys.path.insert(0, str(_HERE))
import schemdraw
import schemdraw.elements as elm
from common import (begin, titleblock, note, rect, flag, net_left, net_right,
                    icbox, wire, dot, res, cap, sw, gnd,
                    WIRE, V48, V15P, V15N, V5R, V33A, NOTE_C)

d = begin(unit=2.0, fontsize=9)
YT, YB = 16.5, 13.5   # LINE_P (tip), LINE_N (ring)

note(d, (0, 21.4), 'LINE/INST-4 QUAD CARD  -  CHANNEL 1 OF 4  (x4 CARDS = CH 9-24)', 12, '#111827')
note(d, (0, 20.8), 'balanced line direct to PCM1864  |  Hi-Z JFET instrument front-end (DI-style) selected per channel by relay', 8, NOTE_C)

# ================= TRS JACK =================
j1 = icbox(d, 1, 11, 2, 7, 'J1\nTRS 1/4"',
           right=[('T', YT), ('R', YB), ('S', 11.8)])
wire(d, (3.5, 11.8), (4.2, 11.8))
gnd(d, (4.2, 11.8), chassis=True)

wire(d, (3.5, YT), (4.0, YT))
wire(d, (3.5, YB), (4.0, YB))
res(d, (4.0, YT), (5.2, YT), 'R3', '220R')
res(d, (4.0, YB), (5.2, YB), 'R4', '220R')
dot(d, (5.8, YT))
dot(d, (5.8, YB))
wire(d, (5.2, YT), (5.8, YT))
wire(d, (5.2, YB), (5.8, YB))

# clamps / RFI
dot(d, (6.3, YT))
d += elm.Diode().at((6.3, YT)).to((6.3, 17.7)).color(V15P).linewidth(1.2).label('D1', fontsize=6.5, loc='left')
flag(d, (6.3, 17.9), '+15V', V15P, up=True)
dot(d, (6.9, YT))
cap(d, (6.9, YT), (6.9, 15.9), 'C1', '330p', WIRE, 6.5)
gnd(d, (6.9, 15.9))
dot(d, (6.3, YB))
d += elm.Diode().at((6.3, 12.3)).to((6.3, YB)).color(V15N).linewidth(1.2).label('D2', fontsize=6.5, loc='left')
flag(d, (6.3, 12.1), '-15V', V15N, up=False)
dot(d, (6.9, YB))
cap(d, (6.9, YB), (6.9, 12.9), 'C2', '330p', WIRE, 6.5)
gnd(d, (6.9, 12.9))

# LINE wires to K1 NC contacts (with DNP pad option)
wire(d, (5.8, YT), (8.2, YT))
wire(d, (5.8, YB), (8.2, YB))
d.theta = 0
d += elm.RBox().at((8.2, YT)).to((9.4, YT)).label('R19 499R', fontsize=6.5, loc='top').label('(DNP)', fontsize=6.5, loc='bottom')
d.theta = 0
d += elm.RBox().at((8.2, YB)).to((9.4, YB)).label('R20 499R', fontsize=6.5, loc='top').label('(DNP)', fontsize=6.5, loc='bottom')
dot(d, (9.8, YT))
dot(d, (9.8, YB))
res(d, (9.8, YT), (9.8, YB), 'R21', '1k DNP')
wire(d, (9.4, YT), (19.8, YT))
wire(d, (9.4, YB), (19.8, YB))
note(d, (6.3, 18.6), 'optional -6dB line pad, DNP by default', 6.5, NOTE_C)

# ================= INST PATH: JFET HI-Z FRONT END =================
# gate branch from T node, drops left of LINE_N start (no crossings)
wire(d, (5.8, YT), (5.6, YT))
wire(d, (5.6, YT), (5.6, 12.6))
res(d, (5.6, 12.6), (6.8, 12.6), 'R22', '1k')
wire(d, (6.8, 12.6), (11.5, 12.6))          # gate rail
res(d, (7.7, 12.6), (7.7, 11.5), 'R23', '1M')
gnd(d, (7.7, 11.5))
cap(d, (8.3, 12.6), (8.3, 11.9), 'C8', '100p', WIRE, 6.5)
gnd(d, (8.3, 11.9))
# antiparallel gate zeners D5/D6
d += elm.Zener().at((8.9, 12.6)).to((8.9, 11.5)).linewidth(1.2).label('D5', fontsize=6.5, loc='left')
d += elm.Zener().at((9.3, 11.5)).to((9.3, 12.6)).linewidth(1.2).label('D6', fontsize=6.5, loc='left')
dot(d, (8.9, 12.6))
dot(d, (9.3, 12.6))
wire(d, (8.9, 11.5), (9.3, 11.5))
gnd(d, (9.1, 11.5))
# rail drops to gate (approach from right)
wire(d, (11.5, 12.6), (11.5, 8.58))
jf = elm.JFetN().at((10, 9.5))
d.theta = 0
d += jf
GA = jf.absanchors['gate']
SR = jf.absanchors['source']
DR = jf.absanchors['drain']
note(d, (8.35, 9.6), 'Q1', 7, '#111827')
note(d, (8.35, 9.05), 'J113', 7, '#111827')
wire(d, (11.5, 8.58), (GA[0], GA[1]))
# drain -> +15V
wire(d, (DR[0], DR[1]), (10, 10.3), V15P)
flag(d, (10, 10.3), '+15V', V15P, up=True)
# source: signal branch + 22k to -15V
dot(d, (10, 8.17))
wire(d, (SR[0], SR[1]), (10, 8.17))
wire(d, (10, 8.17), (9.4, 8.17))
wire(d, (9.4, 8.17), (9.4, 8.0))
dot(d, (9.4, 8.0))
d.theta = 0
d += elm.RBox().at((10, 8.17)).to((10, 6.6)).label('R25 22k', fontsize=6.5, loc='right')
wire(d, (10, 6.6), (10, 5.5), V15N)
flag(d, (10, 5.5), '-15V', V15N, up=False)
note(d, (11.8, 10.9), 'source ~ +1.5V, Id ~ 0.7mA', 6.5, NOTE_C)

# ================= OPA1632 DIFFERENTIAL DRIVER (G = 0.5) =================
opa = icbox(d, 14, 5.0, 3.5, 8.0, 'U2\nOPA1632',
            left=[('IN+', 8.0), ('VOCM', 7.0), ('IN-', 6.0)],
            right=[('V+', 12.5), ('OUT+', 12.0), ('OUT-', 7.0), ('V-', 5.5)])
# signal: source -> C10 -> Rg_a -> IN+
d.theta = 0
d += elm.Capacitor2().at((9.6, 8.0)).to((10.8, 8.0)).label('C10 10uF', fontsize=6.5, loc='top')
wire(d, (9.4, 8.0), (9.6, 8.0))
res(d, (11.3, 8.0), (12.5, 8.0), 'R24', '2.0k')
wire(d, (10.8, 8.0), (11.3, 8.0))
wire(d, (12.5, 8.0), (13.5, 8.0))
# IN- leg
wire(d, (13.5, 6.0), (13.0, 6.0))
dot(d, (13.2, 6.0))
res(d, (13.0, 6.0), (11.8, 6.0), 'R26', '2.0k')
d.theta = 0
d += elm.Capacitor2().at((11.6, 6.0)).to((10.6, 6.0)).label('C11 10uF', fontsize=6.5, loc='top')
wire(d, (10.6, 6.0), (10.9, 6.0))
gnd(d, (10.9, 6.0))
# Rf_a: OUT+ -> down -> left -> up to IN- net (one plain crossing over OUT- wire)
wire(d, (18.0, 12.0), (19.2, 12.0))
dot(d, (18.6, 12.0))
wire(d, (18.6, 12.0), (18.6, 4.4))
d.theta = 0
d += elm.RBox().at((15.4, 4.4)).to((16.6, 4.4)).label('R27 1k', fontsize=6.5, loc='top')
d.theta = 0
d += elm.Capacitor().at((15.4, 3.7)).to((16.6, 3.7)).label('C12 1nF', fontsize=6.5, loc='bottom')
wire(d, (15.4, 4.4), (15.4, 3.7))
wire(d, (16.6, 4.4), (16.6, 3.7))
wire(d, (18.6, 4.4), (16.6, 4.4))
wire(d, (15.4, 4.4), (13.2, 4.4))
wire(d, (13.2, 4.4), (13.2, 6.0))
# Rf_b: OUT- -> down -> left -> up to IN+ net
wire(d, (18.0, 7.0), (19.4, 7.0))
dot(d, (18.9, 7.0))
wire(d, (18.9, 7.0), (18.9, 2.8))
d.theta = 0
d += elm.RBox().at((15.4, 2.8)).to((16.6, 2.8)).label('R28 1k', fontsize=6.5, loc='bottom')
d.theta = 0
d += elm.Capacitor().at((15.4, 2.1)).to((16.6, 2.1)).label('C13 1nF', fontsize=6.5, loc='bottom')
wire(d, (15.4, 2.8), (15.4, 2.1))
wire(d, (16.6, 2.8), (16.6, 2.1))
wire(d, (18.9, 2.8), (16.6, 2.8))
wire(d, (15.4, 2.8), (9.4, 2.8))
wire(d, (9.4, 2.8), (9.4, 8.0))
# power + VOCM
wire(d, (18.0, 12.5), (18.3, 12.5), V15P)
flag(d, (18.3, 12.5), '+15V', V15P, up=True)
wire(d, (18.0, 5.5), (18.0, 5.85), V15N)
flag(d, (18.0, 5.85), '-15V', V15N, up=True)
net_left(d, (13.45, 7.0), 'VCM', V33A, 7)
note(d, (14.0, 4.5), 'G = Rf/Rg = 0.5  (FS = +13.3 dBu)', 6.5, NOTE_C)

# ================= K1 MODE RELAY (SPDT x2 per pole) =================
# K1-A: NC from LINE_P at y16.5, NO from OPA OUT+ at y15.5
sw(d, (19.8, YT), (20.8, YT), 'K1-A NC')
wire(d, (20.8, YT), (21.6, YT))
sw(d, (19.8, 15.5), (20.8, 15.5), 'K1-A NO')
wire(d, (20.8, 15.5), (21.2, 15.5))
wire(d, (21.2, 15.5), (21.2, YT))
dot(d, (21.2, YT))
# OUT+ route up to NO
wire(d, (19.2, 12.0), (19.2, 15.5))
wire(d, (19.2, 15.5), (19.8, 15.5))
# K1-B: NC from LINE_N at y13.5, NO from OPA OUT- at y12.5
sw(d, (19.8, YB), (20.8, YB), 'K1-B NC')
wire(d, (20.8, YB), (21.6, YB))
sw(d, (19.8, 12.5), (20.8, 12.5), 'K1-B NO')
wire(d, (20.8, 12.5), (21.2, 12.5))
wire(d, (21.2, 12.5), (21.2, YB))
dot(d, (21.2, YB))
wire(d, (19.4, 7.0), (19.4, 12.5))
wire(d, (19.4, 12.5), (19.8, 12.5))
note(d, (16.4, 17.3), 'NC (unpowered) = LINE balanced pass-through', 6.5, NOTE_C)

# ================= CARD EDGE OUTPUTS =================
res(d, (22.0, YT), (23.2, YT), 'R29', '100R')
res(d, (22.0, YB), (23.2, YB), 'R30', '100R')
wire(d, (21.6, YT), (22.0, YT))
wire(d, (21.6, YB), (22.0, YB))
wire(d, (23.2, YT), (25.5, YT))
wire(d, (23.2, YB), (25.5, YB))

# ================= CARD EDGE CONNECTOR =================
cn = icbox(d, 26.0, 9.5, 2.4, 9.5, 'CN1\n2x10',
           left=[('15V', 18.2), ('AIN1P', YT), ('-15V', 14.9), ('AIN1N', YB),
                 ('3V3A', 12.6), ('5VR', 11.8), ('AGND', 11.0)], pinsize=6)
for nm, yy in [('15V', 18.2), ('-15V', 14.9), ('3V3A', 12.6), ('5VR', 11.8)]:
    wire(d, (25.6, yy), (26.0, yy))
    net_left(d, (25.55, yy), nm, WIRE, 6.5)
wire(d, (25.6, 11.0), (26.0, 11.0))
gnd(d, (25.0, 11.0))
note(d, (26.0, 8.9), 'also: SER (D/C/L chain, sheet 8)', 6.5, NOTE_C)
note(d, (26.0, 8.35), 'and AIN2P..AIN4N (channels 2-4)', 6.5, NOTE_C)

# ================= RELAY COIL =================
rect(d, (24.2, 9.0), (24.8, 9.9), fill='#FEF3C7', lw=1.1, color='#78350F')
note(d, (24.5, 9.45), 'K1', 7, '#78350F', halign='center')
wire(d, (24.5, 9.9), (24.5, 10.25), V5R)
flag(d, (24.5, 10.25), '5V_RLY', V5R)
wire(d, (24.5, 9.0), (24.5, 8.6))
net_right(d, (24.55, 8.6), 'K1-DR', WIRE, 6.5)
d.theta = 0
d += elm.Line().at((24.5, 10.55)).to((24.5, 12.2)).color('#CBD5E1').linewidth(0.8)
d += elm.Line().at((24.5, 12.2)).to((20.3, 12.2)).color('#CBD5E1').linewidth(0.8)
note(d, (20.0, 11.7), 'TQ2-5V DPDT: pole A = tip, pole B = ring', 6.5, NOTE_C)

# ================= VCM DIVIDER =================
flag(d, (1.5, 6.3), '3V3A', V33A)
res(d, (1.5, 6.0), (1.5, 4.7), 'R31', '10k', V33A)
dot(d, (1.5, 4.4), V33A)
wire(d, (1.5, 4.7), (1.5, 4.1), V33A)
cap(d, (1.9, 4.4), (3.1, 4.4), 'C14', '10uF', V33A, 6.5, pol=True)
wire(d, (1.5, 4.4), (1.9, 4.4), V33A)
gnd(d, (3.1, 4.4))
res(d, (1.5, 4.1), (1.5, 2.8), 'R32', '10k', V33A)
gnd(d, (1.5, 2.8), V33A)
net_left(d, (1.4, 4.4), 'VCM', V33A, 7)
note(d, (0.5, 1.6), 'VCM divider shared by 4 channels', 6.5, NOTE_C)

# ================= NOTES =================
note(d, (4.2, 4.6), 'LINE MODE: balanced source feeds PCM1864 differential input', 7, NOTE_C)
note(d, (4.2, 4.05), 'directly (+4dBu -> -3dBFS; PGA trims). DNP pad for hot sources.', 7, NOTE_C)
note(d, (4.2, 3.5), 'INST MODE: 1M Ohm Hi-Z, J113 follower (DI-box style front end),', 7, NOTE_C)
note(d, (4.2, 2.95), 'OPA1632 G=0.5 -> FS +13.3dBu; passive pickups OK; PGA 0..+32dB.', 7, NOTE_C)
note(d, (4.2, 2.4), 'JFET gate stays connected in LINE mode (1M load, harmless).', 7, NOTE_C)
note(d, (4.2, 1.85), 'Channels 2-4 identical (-CH2..CH4); ADC input network on main board (sheet 4).', 7, NOTE_C)
note(d, (4.2, 1.3), 'Main-board AIN network: 1uF + 470R + 1nF + BAV199 clamps -> PCM1864 AIN.', 7, NOTE_C)
note(d, (4.2, 0.75), 'TS plugs: ring = ground at jack normal; TRS balanced plugs keep true balanced.', 7, NOTE_C)

titleblock(d, 'LINE/INST-4 QUAD CARD (CH 1/4)', 3, total=8)
d.save(str(_OUT / 'sheet-03-lineinst-card.svg'))
d.save(str(_OUT / 'sheet-03-lineinst-card.png'), dpi=110)
print('sheet3 bbox:', d.get_bbox())
