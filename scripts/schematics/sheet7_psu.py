"""UHAC-24 Sheet 7: Linear power supply + phantom."""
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
                    WIRE, V48, V15P, V15N, V5R, V33A, V33D, NOTE_C)

d = begin(unit=2.0, fontsize=9)

note(d, (0, 25.4), 'POWER SUPPLY  -  CUSTOM TOROID + LINEAR RAILS  (ZERO-NOISE DESIGN)', 12, '#111827')
note(d, (0, 24.8), 'all-linear, CRC-filtered, star-grounded  |  no SMPS anywhere near analog  |  locally wound transformer', 8, NOTE_C)

# ================= MAINS =================
j1 = icbox(d, 0.5, 20.5, 2, 3, 'J1\nIEC C14',
           right=[('L', 23.0), ('N', 22.0), ('E', 21.0)], pinsize=7)
wire(d, (3.0, 21.0), (3.5, 21.0))
gnd(d, (3.5, 21.0), chassis=True)
note(d, (0.3, 19.8), 'E = chassis earth stud = STAR POINT', 6.5, NOTE_C)
wire(d, (3.0, 23.0), (3.2, 23.0))
res(d, (3.2, 23.0), (4.4, 23.0), 'F1', 'T2A', WIRE, 6.5)
wire(d, (4.4, 23.0), (5.0, 23.0))
sw(d, (5.0, 23.0), (6.2, 23.0), '')
wire(d, (6.2, 23.0), (7.2, 23.0))
wire(d, (7.2, 23.0), (7.2, 22.5))
wire(d, (7.2, 22.5), (9.0, 22.5))
wire(d, (3.0, 22.0), (5.0, 22.0))
sw(d, (5.0, 22.0), (6.2, 22.0), '')
wire(d, (6.2, 22.0), (7.2, 22.0))
wire(d, (7.2, 22.0), (7.2, 21.5))
wire(d, (7.2, 21.5), (9.0, 21.5))
# MOV + X2 across L/N
d.theta = 0
d += elm.RBox().at((7.8, 22.5)).to((7.8, 21.5)).label('RV1', fontsize=6, loc='top').label('MOV 275V', fontsize=6, loc='bottom')
dot(d, (7.8, 22.5))
dot(d, (7.8, 21.5))
d.theta = 0
d += elm.Capacitor().at((8.4, 22.5)).to((8.4, 21.5)).label('C0', fontsize=6, loc='top').label('10n X2', fontsize=6, loc='bottom')
dot(d, (8.4, 22.5))
dot(d, (8.4, 21.5))
note(d, (4.4, 21.3), 'SW1-A/SW1-B = one DPST mains rocker', 6.5, NOTE_C)

# ================= TRANSFORMER =================
t1 = icbox(d, 9, 15.5, 2.5, 8.2, 'T1\nTOROID\n60VA',
           left=[('P1', 22.5), ('P2', 21.5)],
           right=[('A1', 23.1), ('A2', 22.3), ('B1', 21.5), ('B2', 20.7),
                  ('C1', 19.9), ('C2', 19.1), ('D1', 18.3), ('D2', 17.5),
                  ('E1', 16.7), ('E2', 16.1)], pinsize=6)
note(d, (9.2, 24.6), 'windings: 2x16V (A,B) 2x9V (C,D) 1x40V (E)', 6.5, NOTE_C)
note(d, (9.2, 15.0), 'local winder spec: 60VA, electrostatic screen optional', 6.5, NOTE_C)

# ================= +15V RAIL (LM317) =================
br1 = icbox(d, 13, 21.9, 2, 1.6, 'BR1\n4xSS16',
            left=[('AC1', 23.1), ('AC2', 22.3)],
            right=[('V+', 23.1), ('V-', 22.3)], pinsize=6)
wire(d, (11.5, 23.1), (12.5, 23.1))
wire(d, (11.5, 22.3), (12.5, 22.3))
gnd(d, (15.6, 22.3))
wire(d, (15.5, 22.3), (15.6, 22.3))
# CRC + LM317
wire(d, (15.5, 23.1), (16.2, 23.1))
cap(d, (16.2, 23.1), (16.2, 22.1), 'C1', '1000u', WIRE, 6.5, pol=True)
gnd(d, (16.2, 22.1))
wire(d, (16.2, 23.1), (17.0, 23.1))
res(d, (17.0, 23.1), (18.0, 23.1), 'R1', '1R 3W')
wire(d, (18.0, 23.1), (18.7, 23.1))
cap(d, (18.7, 23.1), (18.7, 22.1), 'C2', '4700u', WIRE, 6.5, pol=True)
gnd(d, (18.7, 22.1))
wire(d, (18.7, 23.1), (19.5, 23.1))
u1 = icbox(d, 19.5, 22.3, 2.5, 1.7, 'U1\nLM317',
           left=[('IN', 23.1), ('ADJ', 22.8)], right=[('OUT', 23.1)], pinsize=6)
wire(d, (22.0, 23.1), (22.7, 23.1))
dot(d, (22.7, 23.1))
wire(d, (22.7, 23.1), (23.4, 23.1), V15P)
flag(d, (23.4, 23.1), '+15V', V15P)
# adj network
wire(d, (19.0, 22.8), (19.0, 21.6))
dot(d, (19.0, 21.6))
res(d, (19.0, 21.6), (19.0, 20.6), 'R2', '2.7k')
gnd(d, (19.0, 20.6))
cap(d, (18.3, 21.6), (18.3, 20.7), 'C3', '10u', WIRE, 6.5, pol=True)
wire(d, (18.3, 21.6), (19.0, 21.6))
gnd(d, (18.3, 20.7))
wire(d, (22.7, 23.1), (22.7, 21.4))
res(d, (21.0, 21.4), (22.0, 21.4), 'R3', '240R')
wire(d, (22.7, 21.4), (22.0, 21.4))
wire(d, (21.0, 21.4), (19.3, 21.4))
wire(d, (19.3, 21.4), (19.3, 21.6))
wire(d, (19.3, 21.6), (19.0, 21.6))
note(d, (23.9, 21.25), 'Vout = 1.25(1+R2/R3) ~ 15.3V', 6.5, NOTE_C)
note(d, (23.9, 20.7), '(use 2.61k for 15.0V; add 2x 1N4002 per datasheet)', 6.5, NOTE_C)

# ================= -15V RAIL (LM337) =================
br2 = icbox(d, 13, 20.2, 2, 1.6, 'BR2\n4xSS16',
            left=[('AC1', 21.5), ('AC2', 20.7)],
            right=[('V+', 21.5), ('V-', 20.7)], pinsize=6)
wire(d, (11.5, 21.5), (12.5, 21.5))
wire(d, (11.5, 20.7), (12.5, 20.7))
gnd(d, (15.6, 21.5))
wire(d, (15.5, 21.5), (15.6, 21.5))
wire(d, (15.5, 20.7), (15.5, 19.4))
cap(d, (16.2, 19.4), (16.2, 18.4), 'C4', '1000u', WIRE, 6.5, pol=True)
wire(d, (15.5, 19.4), (16.2, 19.4))
gnd(d, (16.2, 18.4))
wire(d, (16.2, 19.4), (17.0, 19.4))
res(d, (17.0, 19.4), (18.0, 19.4), 'R4', '1R 3W')
wire(d, (18.0, 19.4), (18.7, 19.4))
cap(d, (18.7, 19.4), (18.7, 18.4), 'C5', '4700u', WIRE, 6.5, pol=True)
gnd(d, (18.7, 18.4))
wire(d, (18.7, 19.4), (19.5, 19.4))
u2 = icbox(d, 19.5, 18.6, 2.5, 1.7, 'U2\nLM337',
           left=[('IN', 19.4), ('ADJ', 19.1)], right=[('OUT', 19.4)], pinsize=6)
wire(d, (22.0, 19.4), (22.7, 19.4))
dot(d, (22.7, 19.4))
wire(d, (22.7, 19.4), (23.4, 19.4), V15N)
flag(d, (23.4, 19.4), '-15V', V15N)
wire(d, (19.0, 19.1), (19.0, 17.9))
dot(d, (19.0, 17.9))
res(d, (19.0, 17.9), (19.0, 16.9), 'R5', '2.7k')
gnd(d, (19.0, 16.9))
cap(d, (18.3, 17.9), (18.3, 17.0), 'C6', '10u', WIRE, 6.5, pol=True)
wire(d, (18.3, 17.9), (19.0, 17.9))
gnd(d, (18.3, 17.0))
wire(d, (22.7, 19.4), (22.7, 17.7))
res(d, (21.0, 17.7), (22.0, 17.7), 'R6', '240R')
wire(d, (22.7, 17.7), (22.0, 17.7))
wire(d, (21.0, 17.7), (19.3, 17.7))
wire(d, (19.3, 17.7), (19.3, 17.9))
wire(d, (19.3, 17.9), (19.0, 17.9))

# ================= 5V0D (7805 #1) =================
br3 = icbox(d, 13, 18.6, 2, 1.6, 'BR3\n4xSS16',
            left=[('AC1', 19.9), ('AC2', 19.1)],
            right=[('V+', 19.9), ('V-', 19.1)], pinsize=6)
wire(d, (11.5, 19.9), (12.5, 19.9))
wire(d, (11.5, 19.1), (12.5, 19.1))
gnd(d, (15.6, 19.1))
wire(d, (15.5, 19.1), (15.6, 19.1))
wire(d, (15.5, 19.9), (15.2, 19.9))
wire(d, (15.2, 19.9), (15.2, 15.8))
wire(d, (15.2, 15.8), (16.2, 15.8))
cap(d, (16.2, 15.8), (16.2, 14.8), 'C7', '470u', WIRE, 6.5, pol=True)
gnd(d, (16.2, 14.8))
wire(d, (16.2, 15.8), (17.5, 15.8))
u3 = icbox(d, 17.5, 14.9, 2.5, 1.7, 'U3\n7805',
           left=[('IN', 15.8)], right=[('OUT', 15.8)], pinsize=6)
gnd(d, (18.75, 14.9))
wire(d, (20.0, 15.8), (20.8, 15.8))
cap(d, (20.8, 15.8), (20.8, 14.8), 'C8', '470u', WIRE, 6.5, pol=True)
gnd(d, (20.8, 14.8))
wire(d, (20.8, 15.8), (21.7, 15.8), V5R)
flag(d, (21.7, 15.8), '5V0D', V5R)
note(d, (17.7, 14.2), 'heatsink; 100n at IN/OUT pins', 6.5, NOTE_C)

# ================= 5V0RLY (7805 #2) =================
br4 = icbox(d, 13, 17.0, 2, 1.6, 'BR4\n4xSS16',
            left=[('AC1', 18.3), ('AC2', 17.5)],
            right=[('V+', 18.3), ('V-', 17.5)], pinsize=6)
wire(d, (11.5, 18.3), (12.5, 18.3))
wire(d, (11.5, 17.5), (12.5, 17.5))
gnd(d, (15.6, 17.5))
wire(d, (15.5, 17.5), (15.6, 17.5))
wire(d, (15.5, 18.3), (15.0, 18.3))
wire(d, (15.0, 18.3), (15.0, 13.8))
wire(d, (15.0, 13.8), (16.2, 13.8))
cap(d, (16.2, 13.8), (16.2, 12.8), 'C9', '470u', WIRE, 6.5, pol=True)
gnd(d, (16.2, 12.8))
wire(d, (16.2, 13.8), (17.5, 13.8))
u4 = icbox(d, 17.5, 12.9, 2.5, 1.7, 'U4\n7805',
           left=[('IN', 13.8)], right=[('OUT', 13.8)], pinsize=6)
gnd(d, (18.75, 12.9))
wire(d, (20.0, 13.8), (20.8, 13.8))
cap(d, (20.8, 13.8), (20.8, 12.8), 'C10', '470u', WIRE, 6.5, pol=True)
gnd(d, (20.8, 12.8))
wire(d, (20.8, 13.8), (21.7, 13.8), V5R)
flag(d, (21.7, 13.8), '5V0_RLY', V5R)

# ================= 3V3A (LT3045) =================
u5 = icbox(d, 17.5, 10.5, 2.5, 2.0, 'U5\nLT3045',
           left=[('IN', 11.5)], right=[('OUT', 11.5)],
           bottom=[('SET', 18.75), ('GND', 17.5)], pinsize=6)
net_left(d, (17.45, 11.5), '5V0D', V5R, 7)
cap(d, (16.6, 11.5), (16.6, 10.6), 'C11', '10u', V5R, 6.5, pol=True)
wire(d, (16.6, 11.5), (17.0, 11.5))
dot(d, (16.85, 11.5))
gnd(d, (16.6, 10.6))
gnd(d, (17.5, 10.5))
wire(d, (18.75, 10.0), (18.75, 9.4))
res(d, (18.75, 9.4), (18.75, 8.4), 'R7', '33.2k', V33A)
gnd(d, (18.75, 8.4))
wire(d, (20.0, 11.5), (20.8, 11.5))
cap(d, (20.8, 11.5), (20.8, 10.6), 'C12', '10u', V33A, 6.5, pol=True)
gnd(d, (20.8, 10.6))
wire(d, (20.8, 11.5), (21.6, 11.5), V33A)
flag(d, (21.6, 11.5), '3V3A', V33A)
note(d, (17.7, 7.9), '0.8uVRMS ultralow noise (ADC VA rail)', 6.5, NOTE_C)

# ================= 3V3D (LP5907) =================
u6 = icbox(d, 24.5, 10.5, 2.5, 2.0, 'U6\nLP5907',
           left=[('IN', 11.5)], right=[('OUT', 11.5)], bottom=[('GND', 25.75)], pinsize=6)
net_left(d, (24.45, 11.5), '5V0D', V5R, 7)
gnd(d, (25.75, 10.5))
wire(d, (27.0, 11.5), (27.8, 11.5))
cap(d, (27.8, 11.5), (27.8, 10.6), 'C13', '10u', V33D, 6.5, pol=True)
gnd(d, (27.8, 10.6))
wire(d, (27.8, 11.5), (28.6, 11.5), V33D)
flag(d, (28.6, 11.5), '3V3D', V33D)

# ================= +48V PHANTOM =================
br5 = icbox(d, 13.5, 3.2, 2, 2.2, 'BR5\n4x1N4007',
            left=[('AC1', 4.6), ('AC2', 3.8)],
            right=[('V+', 4.6), ('V-', 3.8)], pinsize=6)
wire(d, (11.5, 16.7), (12.5, 16.7))
wire(d, (12.5, 16.7), (12.5, 4.6))
wire(d, (12.5, 4.6), (13.0, 4.6))
wire(d, (11.5, 16.1), (12.9, 16.1))
wire(d, (12.9, 16.1), (12.9, 3.8))
wire(d, (12.9, 3.8), (13.0, 3.8))
gnd(d, (15.6, 3.8))
wire(d, (15.5, 3.8), (15.6, 3.8))
wire(d, (15.5, 4.6), (16.0, 4.6))
dot(d, (15.8, 4.6))
res(d, (16.0, 4.6), (17.0, 4.6), 'R8', '1.2k 2W')
wire(d, (17.0, 4.6), (17.4, 4.6))
dot(d, (17.4, 4.6))
d += elm.Zener().at((17.4, 4.6)).to((17.4, 3.6)).linewidth(1.2).label('D1 47V', fontsize=6.5, loc='right')
gnd(d, (17.4, 3.6))
q1 = icbox(d, 17.9, 3.4, 1.5, 2.4, 'Q1\nBD135',
           left=[('B', 4.6)], top=[('C', 18.65)], bottom=[('E', 18.65)], pinsize=6.5)
wire(d, (15.8, 4.6), (15.8, 6.3))
wire(d, (15.8, 6.3), (18.65, 6.3))
wire(d, (18.65, 6.3), (18.65, 5.8))
wire(d, (18.65, 2.9), (19.2, 2.9))
res(d, (19.2, 2.9), (20.2, 2.9), 'R9', '10R')
dot(d, (20.5, 2.9))
cap(d, (20.5, 2.9), (20.5, 1.9), 'C14', '470u', V48, 6.5, pol=True)
gnd(d, (20.5, 1.9))
res(d, (21.1, 2.9), (21.1, 1.8), 'R10', '4.7k', V48)
gnd(d, (21.1, 1.8))
wire(d, (20.2, 2.9), (22.2, 2.9), V48)
flag(d, (22.2, 2.9), '+48V', V48)
note(d, (23.0, 3.5), '~46.5V within P48 spec;', 6.5, NOTE_C)
note(d, (23.0, 2.95), 'per-channel PTC on cards', 6.5, NOTE_C)

# ================= STAR GROUND / SAFETY NOTES =================
note(d, (0, 8.6), 'STAR GROUND: every 0V return lands on ONE star bus at the', 7, NOTE_C)
note(d, (0, 8.05), 'PSU (chassis earth stud). Rail CRC grounds return separately.', 7, NOTE_C)
note(d, (0, 7.5), 'Analog 0V and digital 0V planes join once, under the ADC array (sheet 4/8).', 7, NOTE_C)
note(d, (0, 6.95), 'Keep toroid + bridges at rear; regulators + LDOs near card slots.', 7, NOTE_C)
note(d, (0, 5.3), 'SAFETY: mains wiring by qualified person; earth bond < 0.1 Ohm;', 7, '#B91C1C')
note(d, (0, 4.75), 'fuse in LINE only; strain relief; enclosure ventilation for ~15W total.', 7, '#B91C1C')
note(d, (0, 3.9), 'LOADS: +/-15V ~550mA (op-amps) | 5V0D ~0.8A (XMOS+LDOs)', 7, NOTE_C)
note(d, (0, 3.35), '| 5V0RLY ~1.2A (relay coils) | 3V3A 0.2A | +48V 0.15A', 7, NOTE_C)
note(d, (0, 2.4), 'Transformer: 2x16V 0.8A, 2x9V 0.7A, 1x40V 0.3A (60VA class).', 7, NOTE_C)
note(d, (0, 1.85), 'Heatsinks: U3/U4 (7805) ~5W each; LM317/337 ~2W each.', 7, NOTE_C)

titleblock(d, 'POWER SUPPLY', 7, total=8)
d.save(str(_OUT / 'sheet-07-power-supply.svg'))
d.save(str(_OUT / 'sheet-07-power-supply.png'), dpi=110)
print('sheet7 bbox:', d.get_bbox())
