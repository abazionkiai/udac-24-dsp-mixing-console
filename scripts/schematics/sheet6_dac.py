"""UHAC-24 Sheet 6: DAC output stage - PCM1690 8-ch + balanced line drivers (DSP output -> analog)."""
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

note(d, (0, 21.6), 'DAC OUTPUT STAGE  -  PCM1690 8-CH  (DSP OUTPUT -> ANALOG, SAME USB CABLE)', 12, '#111827')
note(d, (0, 21.0), 'UAC2 playback path: PC console DSP -> XMOS -> TDM256 -> DAC -> 8x balanced line outs (+ optional headphone)', 8, NOTE_C)

# ================= PCM1690 =================
dac = icbox(d, 7, 11, 5, 8, 'U1\nPCM1690',
            left=[('DIN', 17.5), ('BCK', 16.5), ('LRK', 15.5), ('MCLK', 14.5),
                  ('SDA', 12.5), ('SCL', 11.7)],
            right=[('O1+', 17.5), ('O1-', 15.5), ('O2+', 14.2), ('O2-', 13.2),
                   ('O3+', 12.2), ('O3-', 11.5)],
            top=[('VA', 8.5), ('VD', 10.5)], pinsize=6.5)
for py, nm, rf in [(17.5, 'TDM_DAC (sh.5)', 'R1'), (16.5, 'BCLK_DAC 12.288M (sh.5)', 'R2'),
                   (15.5, 'LRCLK_DAC 48k (sh.5)', 'R3'), (14.5, 'MCLK_DAC 24.576M (sh.4)', 'R4')]:
    wire(d, (5.2, py), (4.8, py))
    net_left(d, (4.75, py), nm, WIRE, 6.5)
    res(d, (4.8, py), (5.8, py), rf, '33R', WIRE, 6.5)
    wire(d, (5.8, py), (6.5, py))
for py, nm in [(12.5, 'SDA (bus, sh.8)'), (11.7, 'SCL (bus, sh.8)')]:
    wire(d, (6.5, py), (4.8, py))
    net_left(d, (4.75, py), nm, WIRE, 6.5)
wire(d, (8.5, 19.5), (8.5, 19.85), V33A)
flag(d, (8.5, 19.85), '3V3A', V33A, up=True)
wire(d, (10.5, 19.5), (10.5, 19.85), V33D)
flag(d, (10.5, 19.85), '3V3D', V33D, up=True)
note(d, (11.8, 20.3), 'decouple VA/VD: 100n + 10uF per pin', 6.5, NOTE_C)

# ================= CH1 OUTPUT NETWORK (x8) =================
wire(d, (12.5, 17.5), (13.0, 17.5))
cap(d, (13.0, 17.5), (14.0, 17.5), 'C1', '10uF', WIRE, 6.5, pol=True)
res(d, (14.3, 17.5), (15.3, 17.5), 'R5', '680R')
wire(d, (15.3, 17.5), (16.0, 17.5))
dot(d, (16.2, 17.5))
cap(d, (16.2, 17.5), (16.2, 16.7), 'C2', '3.3nF', WIRE, 6.5)
gnd(d, (16.2, 16.7))
wire(d, (12.5, 15.5), (13.0, 15.5))
cap(d, (13.0, 15.5), (14.0, 15.5), 'C3', '10uF', WIRE, 6.5, pol=True)
res(d, (14.3, 15.5), (15.3, 15.5), 'R6', '680R')
wire(d, (15.3, 15.5), (16.0, 15.5))
dot(d, (16.2, 15.5))
cap(d, (16.2, 15.5), (16.2, 14.7), 'C4', '3.3nF', WIRE, 6.5)
gnd(d, (16.2, 14.7))
note(d, (12.6, 13.9), 'R5/C2 + R6/C4 = ~71kHz image LPF per leg', 6.5, NOTE_C)

# ================= OPA1632 LINE DRIVER (G = 1) =================
opa = icbox(d, 18, 13, 3.5, 6, 'U2\nOPA1632',
            left=[('IN+', 17.5), ('IN-', 15.5), ('VOCM', 14.2)],
            right=[('V+', 18.7), ('OUT+', 18.0), ('OUT-', 14.0), ('V-', 13.5)], pinsize=6.5)
res(d, (16.0, 17.5), (17.2, 17.5), 'R7', '1.0k')
res(d, (16.0, 15.5), (17.2, 15.5), 'R8', '1.0k')
wire(d, (17.2, 17.5), (17.5, 17.5))
wire(d, (17.2, 15.5), (17.5, 15.5))
wire(d, (17.5, 14.2), (16.8, 14.2))
gnd(d, (16.8, 14.2))

# Rf_a: OUT+ -> x22.6 down -> y12.6 left -> x17.35 up -> IN- net
wire(d, (22.0, 18.0), (22.6, 18.0))
dot(d, (22.6, 18.0))
d.theta = 0
d += elm.RBox().at((19.5, 12.6)).to((20.7, 12.6)).label('R9 1.0k', fontsize=6.5, loc='top')
d.theta = 0
d += elm.Capacitor().at((19.5, 11.9)).to((20.7, 11.9)).label('C5 220p', fontsize=6.5, loc='bottom')
wire(d, (19.5, 12.6), (19.5, 11.9))
wire(d, (20.7, 12.6), (20.7, 11.9))
wire(d, (22.6, 18.0), (22.6, 12.6))
wire(d, (22.6, 12.6), (20.7, 12.6))
wire(d, (19.5, 12.6), (17.35, 12.6))
wire(d, (17.35, 12.6), (17.35, 15.5))
dot(d, (17.35, 15.5))

# Rf_b: OUT- -> x23.2 down -> y10.9 left -> x15.45 up -> IN+ net (one plain crossing over IN- wire)
wire(d, (22.0, 14.0), (23.2, 14.0))
dot(d, (23.2, 14.0))
d.theta = 0
d += elm.RBox().at((19.5, 10.9)).to((20.7, 10.9)).label('R10 1.0k', fontsize=6.5, loc='top')
d.theta = 0
d += elm.Capacitor().at((19.5, 10.2)).to((20.7, 10.2)).label('C6 220p', fontsize=6.5, loc='bottom')
wire(d, (19.5, 10.9), (19.5, 10.2))
wire(d, (20.7, 10.9), (20.7, 10.2))
wire(d, (23.2, 14.0), (23.2, 10.9))
wire(d, (23.2, 10.9), (20.7, 10.9))
wire(d, (19.5, 10.9), (15.45, 10.9))
wire(d, (15.45, 10.9), (15.45, 17.5))
dot(d, (15.45, 17.5))

wire(d, (22.0, 18.7), (22.4, 18.7), V15P)
flag(d, (22.4, 18.7), '+15V', V15P, up=True)
wire(d, (22.0, 13.5), (22.4, 13.5), V15N)
flag(d, (22.4, 13.5), '-15V', V15N, up=False)
note(d, (24.3, 11.6), 'G = 1, VOCM = 0V -> true balanced out', 6.5, NOTE_C)

# ================= OUTPUT JACK (CH1) =================
res(d, (23.4, 18.0), (24.4, 18.0), 'R11', '51R')
wire(d, (22.6, 18.0), (23.4, 18.0))
res(d, (23.6, 14.0), (24.6, 14.0), 'R12', '51R')
wire(d, (23.2, 14.0), (23.6, 14.0))
j1 = icbox(d, 26.0, 13.0, 2.2, 6.0, 'J1\nTRS 1/4"',
           left=[('T', 18.0), ('R', 14.0), ('S', 13.6)], pinsize=7)
wire(d, (24.4, 18.0), (25.5, 18.0))
wire(d, (24.6, 14.0), (25.5, 14.0))
wire(d, (25.5, 13.6), (24.9, 13.6))
gnd(d, (24.9, 13.6), chassis=True)

for py, nm in [(14.2, 'CH2+'), (13.2, 'CH2-'), (12.2, 'CH3+'), (11.5, 'CH3-')]:
    wire(d, (12.5, py), (13.6, py))
    net_right(d, (13.65, py), nm + ' net', WIRE, 6)
note(d, (12.7, 10.7), 'O2..O8 -> identical networks (x8 line outs)', 6.5, NOTE_C)
note(d, (12.7, 10.15), 'CH1/2 = MAIN pair (option: XLR instead of TRS)', 6.5, NOTE_C)

# ================= HEADPHONE OPTION =================
note(d, (26.0, 20.3), 'HEADPHONE (optional): CH7/8 feed a', 7, NOTE_C)
note(d, (26.0, 19.75), 'TPA6120A2 amp board (2x 130mW, 16-600R)', 7, NOTE_C)

# ================= NOTES =================
note(d, (0, 5.3), 'TDM256: 8 slots x 32bit @ 48kHz, BCLK 12.288MHz (dedicated XMOS port pair,', 7, NOTE_C)
note(d, (0, 4.75), 'same 24.576MHz clock domain as ADCs - zero drift in/out).', 7, NOTE_C)
note(d, (0, 4.2), 'Volume/mute done in DSP on the PC console; DAC runs at fixed FS.', 7, NOTE_C)
note(d, (0, 3.65), 'Expandable: 2nd/3rd PCM1690 -> 16/24 outs (XMOS TDM headroom).', 7, NOTE_C)
note(d, (0, 3.1), 'Output: ~+4dBu nominal balanced (full-scale set in DSP).', 7, NOTE_C)
note(d, (0, 2.55), 'I2C on the same STM32 bus as the ADCs (sheet 8, unique address).', 7, NOTE_C)
note(d, (0, 2.0), 'Pin names simplified - map to package pins per PCM1690 datasheet.', 7, NOTE_C)
note(d, (0, 1.45), 'Anti-thump: AC path + DSP-side fade on stream start/stop.', 7, NOTE_C)

titleblock(d, 'DAC OUTPUT STAGE (PCM1690)', 6, total=8)
d.save(str(_OUT / 'sheet-06-dac-output.svg'))
d.save(str(_OUT / 'sheet-06-dac-output.png'), dpi=110)
print('sheet6 bbox:', d.get_bbox())
