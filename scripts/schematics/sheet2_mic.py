"""UHAC-24 Sheet 2: MIC-4 quad card (channel 1 of 4 shown in full)."""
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
YT, YB = 16.5, 13.5   # top leg (XLR3->IN-), bottom leg (XLR2->IN+)

# ================= TITLE =================
note(d, (0, 21.8), 'MIC-4 QUAD CARD  -  CHANNEL 1 OF 4  (x2 CARDS = CH 1-8)', 12, '#111827')
note(d, (0, 21.2), 'INA217 low-noise preamp + P48 phantom + 2-relay coarse gain + OPA1632 differential ADC driver', 8, NOTE_C)

# ================= XLR INPUT =================
j1 = icbox(d, 1, 11, 2, 7, 'J1\nXLR-3F',
           right=[('3', YT), ('2', YB), ('1', 11.8)])
wire(d, (3.5, 11.8), (4.2, 11.8))
gnd(d, (4.2, 11.8), chassis=True)
note(d, (1.0, 10.3), 'pin 1 -> chassis stud (sheet 8)', 6.5, NOTE_C)

wire(d, (3.5, YT), (10.3, YT))   # top leg to RFI R
wire(d, (3.5, YB), (10.3, YB))   # bottom leg

# ================= PHANTOM +48V =================
flag(d, (4.5, 19.9), '+48V', V48, up=True)
wire(d, (4.5, 19.55), (4.5, 19.2), V48)
res(d, (4.5, 19.2), (6.3, 19.2), 'F1', 'PTC 100mA', V48, 6.5)
dot(d, (6.8, 19.2), V48)
wire(d, (6.3, 19.2), (6.8, 19.2), V48)
# K3-A -> top leg
wire(d, (6.8, 19.2), (6.8, 18.6), V48)
sw(d, (6.8, 18.6), (8.6, 18.6), 'K3-A', V48)
wire(d, (8.6, 18.6), (8.6, 18.3), V48)
res(d, (8.6, 18.3), (8.6, 17.0), 'R1', '6.81k', V48, 6.5)
wire(d, (8.6, 17.0), (8.6, YT), V48)
dot(d, (8.6, YT))
# K3-B -> bottom leg (one plain crossing over top leg at x6.8)
wire(d, (6.8, 19.2), (6.8, 15.3), V48)
sw(d, (6.8, 15.3), (8.6, 15.3), 'K3-B', V48)
wire(d, (8.6, 15.3), (8.6, 15.0), V48)
res(d, (8.6, 15.0), (8.6, 13.9), 'R2', '6.81k', V48, 6.5)
wire(d, (8.6, 13.9), (8.6, YB), V48)
dot(d, (8.6, YB))
note(d, (8.9, 12.6), 'R1/R2 matched 0.1% -> CMRR', 6.5, NOTE_C)

# ================= RFI / PROTECTION =================
res(d, (10.3, YT), (11.8, YT), 'R3', '220R')
dot(d, (12.2, YT))
d += elm.Diode().at((12.2, YT)).to((12.2, 17.7)).color(V15P).linewidth(1.2).label('D1', fontsize=6.5, loc='left')
flag(d, (12.2, 17.9), '+15V', V15P, up=True)
dot(d, (12.8, YT))
cap(d, (12.8, YT), (12.8, 15.9), 'C1', '330p', WIRE, 6.5)
gnd(d, (12.8, 15.9))
res(d, (10.3, YB), (11.8, YB), 'R4', '220R')
dot(d, (12.2, YB))
d += elm.Diode().at((12.2, 12.3)).to((12.2, YB)).color(V15N).linewidth(1.2).label('D2', fontsize=6.5, loc='left')
flag(d, (12.2, 12.1), '-15V', V15N, up=False)
dot(d, (12.8, YB))
cap(d, (12.8, YB), (12.8, 12.9), 'C2', '330p', WIRE, 6.5)
gnd(d, (12.8, 12.9))
note(d, (9.3, 11.2), 'RFI filter + phantom clamp (D1/D2 1N4148)', 6.5, NOTE_C)

# ================= INA217 PREAMP =================
ina = icbox(d, 15, 11.5, 3.5, 7.5, 'U1\nINA217',
            left=[('IN-', YT), ('IN+', YB)],
            right=[('V+', 18.3), ('OUT', YT), ('V-', 13.1), ('REF', 12.3)],
            bottom=[('RG1', 17.5), ('RG2', 16.0)])
wire(d, (12.8, YT), (14.5, YT))
wire(d, (12.8, YB), (14.5, YB))
flag(d, (19.4, 18.3), '+15V', V15P)
wire(d, (19.0, 18.3), (19.4, 18.3), V15P)
flag(d, (19.4, 13.1), '-15V', V15N, up=False)
wire(d, (19.0, 13.1), (19.4, 13.1), V15N)
wire(d, (19.0, 12.3), (19.0, 11.9))
flag(d, (19.0, 11.9), 'REF', WIRE, up=False)
note(d, (15, 19.7), 'decouple each supply pin: 100n + 10uF', 6.5, NOTE_C)

# ================= GAIN NETWORK =================
wire(d, (17.5, 11.0), (17.5, 8.4))
sw(d, (17.5, 8.4), (18.5, 8.4), 'K2-A')
res(d, (18.6, 8.4), (19.6, 8.4), 'R7', '1.0k')
wire(d, (19.6, 8.4), (19.8, 8.4))
res(d, (19.9, 8.4), (21.1, 8.4), 'R8', '91R')
wire(d, (21.1, 8.4), (21.3, 8.4))
dot(d, (19.7, 8.4))
wire(d, (19.7, 8.4), (19.7, 9.0))
sw(d, (19.7, 9.0), (21.3, 9.0), 'K1-A')
dot(d, (21.3, 8.4))
wire(d, (21.3, 9.0), (21.3, 8.4))
res(d, (21.4, 8.4), (22.6, 8.4), 'R9', '10R')
wire(d, (22.6, 8.4), (24.0, 8.4))
wire(d, (24.0, 8.4), (24.0, 7.4))
wire(d, (24.0, 7.4), (16.0, 7.4))
wire(d, (16.0, 7.4), (16.0, 11.0))
note(d, (24.8, 7.0), 'RG ladder: K2-A inserts R7 (+21dB); K1-A shorts R8 (+60dB)', 7, NOTE_C)
note(d, (24.8, 6.45), 'INA217 gain = 1 + 10k/RG:  101R=+40dB | 10R=+60dB | 1.01k=+21dB', 7, NOTE_C)
note(d, (24.8, 5.9), 'fine trim 0..+32dB in PCM1864 PGA via I2C (sheet 4)', 7, NOTE_C)

# ================= OPA1632 DIFFERENTIAL DRIVER =================
opa = icbox(d, 22.4, 12.2, 3.6, 7.3, 'U2\nOPA1632',
            left=[('IN+', YT), ('IN-', YB), ('VOCM', 15.1)],
            right=[('V+', 18.9), ('OUT+', 17.6), ('OUT-', 13.4), ('V-', 12.6)])
# INA OUT -> C3 -> node -> R10 (Rg_a) -> IN+
wire(d, (19.0, YT), (18.4, YT))
cap(d, (18.4, YT), (19.4, YT), 'C3', '10uF', WIRE, 6.5, pol=True)
dot(d, (19.6, YT))
wire(d, (19.4, YT), (19.8, YT))
res(d, (19.8, YT), (21.0, YT), 'R10', '4.02k')
wire(d, (21.0, YT), (21.9, YT))
# IN- leg: R11 series then C4 to ground
wire(d, (21.9, YB), (21.6, YB))
res(d, (21.6, YB), (20.4, YB), 'R11', '4.02k')
wire(d, (20.4, YB), (20.1, YB))
wire(d, (20.1, YB), (20.1, 12.4))
cap(d, (20.1, 12.4), (20.1, 11.4), 'C4', '10uF', WIRE, 6.5, pol=True)
gnd(d, (20.1, 11.4))
# Rf_a: OUT+ -> x27 down -> y10.9 left -> x21.9 up -> IN- net
dot(d, (27.0, 17.6))
wire(d, (26.6, 17.6), (27.0, 17.6))
d.theta = 0
d += elm.RBox().at((23.5, 10.9)).to((24.7, 10.9)).label('R12 1.0k', fontsize=6.5, loc='top')
d.theta = 0
d += elm.Capacitor().at((23.5, 11.6)).to((24.7, 11.6)).label('C5 1nF', fontsize=6.5, loc='top')
wire(d, (23.5, 10.9), (23.5, 11.6))
wire(d, (24.7, 10.9), (24.7, 11.6))
wire(d, (27.0, 17.6), (27.0, 10.9))
wire(d, (27.0, 10.9), (24.7, 10.9))
wire(d, (23.5, 10.9), (21.9, 10.9))
wire(d, (21.9, 10.9), (21.9, YB))
dot(d, (21.9, YB))
# Rf_b: OUT- -> x28.2 down -> y9.9 left -> x19.6 up -> IN+ net
dot(d, (28.2, 13.4))
wire(d, (26.6, 13.4), (28.2, 13.4))
d.theta = 0
d += elm.RBox().at((23.5, 9.9)).to((24.7, 9.9)).label('R13 1.0k', fontsize=6.5, loc='bottom')
d.theta = 0
d += elm.Capacitor().at((23.5, 8.95)).to((24.7, 8.95)).label('C6 1nF', fontsize=6.5, loc='bottom')
wire(d, (23.5, 9.9), (23.5, 8.95))
wire(d, (24.7, 9.9), (24.7, 8.95))
wire(d, (28.2, 13.4), (28.2, 9.9))
wire(d, (28.2, 9.9), (24.7, 9.9))
wire(d, (23.5, 9.9), (19.6, 9.9))
wire(d, (19.6, 9.9), (19.6, YT))
dot(d, (19.6, YT))
# power + VOCM
wire(d, (26.6, 18.9), (26.6, 19.25), V15P)
flag(d, (26.6, 19.25), '+15V', V15P)
wire(d, (26.6, 12.6), (26.2, 12.6), V15N)
flag(d, (26.2, 12.6), '-15V', V15N, up=False)
net_left(d, (21.85, 15.1), 'VCM', V33A, 7)
note(d, (24.9, 8.85), 'G = Rf/Rg = 0.25; Rf//Cf ~159kHz LPF', 6.5, NOTE_C)

# ================= CARD EDGE OUTPUTS =================
res(d, (28.6, 17.6), (29.8, 17.6), 'R14', '100R')
wire(d, (27.0, 17.6), (28.6, 17.6))
res(d, (28.6, 13.4), (29.8, 13.4), 'R15', '100R')
wire(d, (28.2, 13.4), (28.6, 13.4))
wire(d, (29.8, 17.6), (32.0, 17.6))
wire(d, (29.8, 13.4), (32.0, 13.4))

# ================= CARD EDGE CONNECTOR =================
cn = icbox(d, 32.5, 10.0, 2.4, 9.4, 'CN1\n2x10',
           left=[('48V', 18.8), ('15V', 18.1), ('AIN1P', 17.6), ('AIN1N', 13.4),
                 ('-15V', 14.9), ('3V3A', 12.6), ('5VR', 11.8), ('AGND', 11.0)], pinsize=6)
for nm, yy in [('48V', 18.8), ('15V', 18.1), ('-15V', 14.9), ('3V3A', 12.6), ('5VR', 11.8)]:
    wire(d, (31.6, yy), (32.0, yy))
    net_left(d, (31.55, yy), nm, WIRE, 6.5)
wire(d, (31.6, 11.0), (32.0, 11.0))
gnd(d, (31.0, 11.0))
note(d, (32.5, 9.45), 'also: SER (D/C/L chain, sheet 8)', 6.5, NOTE_C)
note(d, (32.5, 8.9), 'and AIN2P..AIN4N (channels 2-4)', 6.5, NOTE_C)

# ================= RELAY COILS =================
for kx, kn in [(6.8, 'K3'), (17.0, 'K1'), (18.5, 'K2')]:
    rect(d, (kx - 0.3, 4.4), (kx + 0.3, 5.3), fill='#FEF3C7', lw=1.1, color='#78350F')
    note(d, (kx, 4.85), kn, 7, '#78350F', halign='center')
    wire(d, (kx, 5.3), (kx, 5.7), V5R)
    flag(d, (kx, 5.7), '5V_RLY', V5R)
    wire(d, (kx, 4.4), (kx, 4.0))
    net_right(d, (kx + 0.05, 4.0), kn + '-DR', WIRE, 6.5)
for kx, ty in [(6.8, 15.3), (17.0, 9.0), (18.5, 8.4)]:
    d.theta = 0
    d += elm.Line().at((kx, 6.45)).to((kx, ty - 0.35)).color('#CBD5E1').linewidth(0.8)
note(d, (0.5, 3.4), 'coils TQ2-5V DPDT (K1/K2 use pole A only); driven by ULN2803 (sheet 8)', 7, NOTE_C)

# ================= VCM DIVIDER =================
flag(d, (1.5, 6.3), '3V3A', V33A)
res(d, (1.5, 6.0), (1.5, 4.7), 'R16', '10k', V33A)
dot(d, (1.5, 4.4), V33A)
wire(d, (1.5, 4.7), (1.5, 4.1), V33A)
wire(d, (1.5, 4.4), (1.9, 4.4), V33A)
cap(d, (1.9, 4.4), (3.1, 4.4), 'C7', '10uF', V33A, 6.5, pol=True)
gnd(d, (3.1, 4.4))
res(d, (1.5, 4.1), (1.5, 2.8), 'R17', '10k', V33A)
gnd(d, (1.5, 2.8), V33A)
net_left(d, (1.4, 4.4), 'VCM', V33A, 7)
note(d, (0.5, 1.6), 'VCM divider shared by 4 channels', 6.5, NOTE_C)

# ================= REF NETWORK =================
net_left(d, (6.0, 2.6), 'REF', WIRE, 7)
res(d, (6.0, 2.6), (7.0, 2.6), 'R18', '100R')
wire(d, (7.0, 2.6), (7.6, 2.6))
gnd(d, (7.6, 2.6))
note(d, (5.6, 1.4), 'INA217 REF pin ground reference', 6.5, NOTE_C)

# ================= GAIN TABLE =================
note(d, (9.5, 4.9), 'GAIN MODES (coarse + PGA fine):', 7.5, '#111827')
note(d, (9.5, 4.35), 'K1 open, K2 open  ->  RG=101R  ->  +40 dB', 7, NOTE_C)
note(d, (9.5, 3.8), 'K1 closed         ->  RG=10R   ->  +60 dB', 7, NOTE_C)
note(d, (9.5, 3.25), 'K2 closed         ->  RG=1.01k ->  +21 dB', 7, NOTE_C)
note(d, (9.5, 2.7), 'PGA adds 0..+32 dB (0.5 dB steps) digitally', 7, NOTE_C)
note(d, (9.5, 2.15), 'total 21..92 dB, FS = +19.3 dBu at U1 out', 7, NOTE_C)
note(d, (9.5, 1.6), 'EIN (150R src, +60 dB) ~ -125 dBu typ', 7, NOTE_C)

# ================= FOOTNOTES =================
note(d, (0.5, 1.0), 'NOTE: channels 2-4 identical (suffix -CH2..CH4). Input network, clamps and PCM1864 are on the main board (sheet 4).', 7, NOTE_C)
note(d, (0.5, 0.45), 'XLR pin 2 = hot -> U1 IN+; pin 3 = cold -> U1 IN-. Phantom per IEC 61938 P48 (per-channel PTC).', 7, NOTE_C)

titleblock(d, 'MIC-4 QUAD CARD (CH 1/4)', 2, total=8)
d.save(str(_OUT / 'sheet-02-mic-card.svg'))
d.save(str(_OUT / 'sheet-02-mic-card.png'), dpi=110)
print('sheet2 bbox:', d.get_bbox())
