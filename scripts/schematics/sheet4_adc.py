"""UHAC-24 Sheet 4: ADC main board - PCM1864 x6 + clocking + I2C."""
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

note(d, (0, 22.0), 'ADC MAIN BOARD  -  6x PCM1864 (U1 SHOWN, SLOTS A1-A6)', 12, '#111827')
note(d, (0, 21.4), '4-ch 110dB ADC per slot, integrated PGA  |  shared MCLK/SCK/LRCK  |  I2C control  |  one clock domain for all 24 ch + DAC', 8, NOTE_C)

# ================= CARD SLOT =================
cn = icbox(d, 1, 7.0, 2.5, 11.5, 'CN1\nSLOT A1',
           right=[('AIN1P', 18.3), ('AIN1N', 17.0), ('AIN2P', 15.2), ('AIN2N', 13.9),
                  ('AIN3P', 12.1), ('AIN3N', 10.8), ('AIN4P', 9.0), ('AIN4N', 7.7)], pinsize=6)
note(d, (1, 6.2), 'x6 slots (A1-A6); MIC cards = A1-A2, LINE/INST = A3-A6', 7, NOTE_C)

# ================= CH1 INPUT NETWORK (x4 per slot) =================
# P leg
wire(d, (3.5, 18.3), (4.2, 18.3))
cap(d, (4.2, 18.3), (5.2, 18.3), 'C1', '1uF', WIRE, 6.5)
dot(d, (5.5, 18.3))
wire(d, (5.2, 18.3), (6.0, 18.3))
d += elm.Diode().at((5.5, 18.3)).to((5.5, 19.1)).color(V33A).linewidth(1.2).label('D1', fontsize=6.5, loc='left')
flag(d, (5.5, 19.1), '3V3A', V33A, up=True)
res(d, (6.0, 18.3), (7.2, 18.3), 'R1', '470R')
wire(d, (7.2, 18.3), (8.5, 18.3))
cap(d, (7.7, 18.3), (7.7, 17.6), 'C2', '1nF', WIRE, 6.5)
dot(d, (7.7, 18.3))
gnd(d, (7.7, 17.6))
# N leg
wire(d, (3.5, 17.0), (4.2, 17.0))
cap(d, (4.2, 17.0), (5.2, 17.0), 'C3', '1uF', WIRE, 6.5)
dot(d, (5.5, 17.0))
wire(d, (5.2, 17.0), (6.0, 17.0))
d += elm.Diode().at((5.5, 16.2)).to((5.5, 17.0)).color(V33A).linewidth(1.2).label('D2', fontsize=6.5, loc='left')
gnd(d, (5.5, 16.2))
res(d, (6.0, 17.0), (7.2, 17.0), 'R2', '470R')
wire(d, (7.2, 17.0), (8.5, 17.0))
cap(d, (8.3, 17.0), (8.3, 16.3), 'C4', '1nF', WIRE, 6.5)
dot(d, (8.3, 17.0))
gnd(d, (8.3, 16.3))
note(d, (4.0, 15.5), 'identical network per channel (C/R/D pattern)', 6.5, NOTE_C)

# ch2-4 direct wires
for yy in (15.2, 13.9, 12.1, 10.8, 9.0, 7.7):
    wire(d, (3.5, yy), (8.5, yy))

# ================= PCM1864 =================
pcm = icbox(d, 9, 6.5, 5, 13, 'U1\nPCM1864',
            left=[('AIN1P', 18.3), ('AIN1M', 17.0), ('AIN2P', 15.2), ('AIN2M', 13.9),
                  ('AIN3P', 12.1), ('AIN3M', 10.8), ('AIN4P', 9.0), ('AIN4M', 7.7)],
            right=[('DOUT', 18.0), ('SCK', 15.5), ('LRCK', 14.0), ('MCLK', 12.5),
                   ('SDA', 10.5), ('SCL', 9.5)],
            top=[('VA', 10.5), ('VD', 12.0)],
            bottom=[('ADR0', 10.5), ('ADR1', 12.0)], pinsize=6.5)
# power flags
wire(d, (10.5, 20.0), (10.5, 20.35), V33A)
flag(d, (10.5, 20.35), '3V3A', V33A, up=True)
wire(d, (12.0, 20.0), (12.0, 20.35), V33D)
flag(d, (12.0, 20.35), '3V3D', V33D, up=True)
note(d, (13.0, 20.5), 'decouple VA/VD: 100n + 10uF per pin', 6.5, NOTE_C)
# address pins
wire(d, (10.5, 6.0), (10.5, 5.5))
net_left(d, (10.45, 5.5), 'ADR0 strap', WIRE, 6.5)
wire(d, (12.0, 6.0), (12.0, 5.5))
net_left(d, (11.95, 5.5), 'ADR1 strap', WIRE, 6.5)
note(d, (9.0, 4.9), 'per-slot I2C address straps (see table)', 6.5, NOTE_C)

# serial pins
wire(d, (14.5, 18.0), (16.2, 18.0))
net_right(d, (16.25, 18.0), 'DOUT_A1 -> XMOS', WIRE, 7)
for py, nm, ref in [(15.5, 'SCK (from XMOS)', 'R9'), (14.0, 'LRCK (from XMOS)', 'R10'), (12.5, 'MCLK_A1 (from U3)', 'R11')]:
    wire(d, (16.9, py), (16.5, py))
    net_right(d, (16.95, py), nm, WIRE, 6.5)
    res(d, (16.5, py), (15.5, py), ref, '33R')
    wire(d, (15.5, py), (14.5, py))

# I2C with pullups (bus to STM32, sheet 8)
wire(d, (14.5, 10.5), (16.8, 10.5))
dot(d, (16.8, 10.5))
res(d, (16.8, 10.5), (16.8, 11.6), 'R12', '4.7k', V33D)
flag(d, (16.8, 11.6), '3V3D', V33D, up=True)
note(d, (15.3, 10.9), 'SDA', 7, WIRE)
wire(d, (14.5, 9.5), (17.6, 9.5))
dot(d, (17.6, 9.5))
res(d, (17.6, 9.5), (17.6, 10.6), 'R13', '4.7k', V33D)
flag(d, (17.6, 10.6), '3V3D', V33D, up=True)
note(d, (15.3, 9.15), 'SCL', 7, WIRE)
note(d, (19.0, 5.6), 'I2C bus: STM32 master (sheet 8), 4.7k pullups here only', 6.5, NOTE_C)

# ================= CLOCK SECTION =================
osc = icbox(d, 22, 16.5, 2.5, 2.5, 'OSC1\nCCHD-957',
            top=[('VDD', 23.25)], bottom=[('GND', 23.25)], right=[('OUT', 17.75)])
wire(d, (23.25, 19.5), (23.25, 20.0), V33A)
flag(d, (23.25, 20.0), '3V3A', V33A, up=True)
cap(d, (23.3, 20.0), (24.5, 20.0), 'C5', '10uF', V33A, 6.5, pol=True)
gnd(d, (24.5, 20.0))
note(d, (25.0, 20.4), 'VDD via 10R + 10uF RC filter', 6.5, NOTE_C)
gnd(d, (23.25, 16.5))
note(d, (21.5, 15.9), '24.576 MHz ultra-low jitter', 6.5, NOTE_C)

wire(d, (24.5, 17.75), (26.2, 17.75))
dot(d, (26.2, 17.75))
# fanout to U3 buffer inputs
wire(d, (26.2, 17.75), (26.2, 19.0))
wire(d, (26.2, 19.0), (26.5, 19.0))
wire(d, (26.2, 17.75), (26.2, 17.5))
wire(d, (26.2, 17.5), (26.5, 17.5))
wire(d, (26.2, 17.75), (26.2, 16.0))
wire(d, (26.2, 16.0), (26.5, 16.0))
wire(d, (26.2, 16.0), (26.2, 14.5))
wire(d, (26.2, 14.5), (26.5, 14.5))

u3 = icbox(d, 27, 13.5, 3.5, 6.5, 'U3\n74LVC125A',
           left=[('A1', 19.0), ('A2', 17.5), ('A3', 16.0), ('A4', 14.5)],
           right=[('Y1', 19.0), ('Y2', 17.5), ('Y3', 16.0), ('Y4', 14.5)],
           top=[('VCC', 28.75)], bottom=[('GND', 28.75)], pinsize=6.5)
wire(d, (28.75, 20.5), (28.75, 20.85), V33D)
flag(d, (28.75, 20.85), '3V3D', V33D, up=True)
gnd(d, (28.75, 13.5))
# buffer outputs with series R
outs = [(19.0, 'CLKIN -> XMOS (sheet 5)', 'R14'), (17.5, 'MCLK_A1', 'R15'),
        (16.0, 'MCLK_A2', 'R16'), (14.5, 'MCLK_A3', 'R17')]
for oy, nm, rf in outs:
    res(d, (31.0, oy), (32.0, oy), rf, '33R')
    wire(d, (30.5, oy), (31.0, oy))
    net_right(d, (32.05, oy), nm, WIRE, 6.5)

u4 = icbox(d, 27, 7.5, 3.5, 4.5, 'U4\n74LVC125A',
           right=[('Y1', 10.5), ('Y2', 9.5), ('Y3', 8.5), ('Y4', 7.8)], pinsize=6.5)
note(d, (25.6, 12.4), 'U4 (same type): inputs from same OSC net', 6.5, NOTE_C)
for oy, nm, rf in [(10.5, 'MCLK_A4', 'R18'), (9.5, 'MCLK_A5', 'R19'), (8.5, 'MCLK_A6', 'R20'), (7.8, 'MCLK_DAC', 'R21')]:
    d.theta = 0
    d += elm.RBox().at((31.0, oy)).to((32.0, oy)).label(rf + ' 33R', fontsize=6.5, loc='top')
    wire(d, (30.5, oy), (31.0, oy))
    net_right(d, (32.05, oy), nm, WIRE, 6.5)

# ================= NOTES =================
note(d, (0, 3.9), 'TDM: each PCM1864 sends its 4 channels on its own DOUT (TDM128, 32-bit slots,', 7, NOTE_C)
note(d, (0, 3.35), 'BCLK 6.144MHz @ 48kHz). Six DOUT lines -> XMOS input ports (sheet 5).', 7, NOTE_C)
note(d, (0, 2.8), 'XMOS is clock master (generates SCK/LRCK, PLL-locked to same 24.576MHz CLKIN).', 7, NOTE_C)
note(d, (0, 2.25), 'PGA fine gain 0..+32dB per channel over I2C from STM32 (sheet 8).', 7, NOTE_C)
note(d, (0, 1.7), 'AGND/DGND planes join at ONE point under the ADC array (star, sheet 8).', 7, NOTE_C)
note(d, (0, 1.15), 'Pin names simplified - map to TSSOP-30 pin numbers per PCM1864 datasheet (SBAS710).', 7, NOTE_C)
note(d, (19.5, 4.9), 'I2C ADDRESS TABLE (strap ADR0/ADR1 per slot):', 7, '#111827')
note(d, (19.5, 4.35), 'A1=00  A2=01  A3=10  A4=11  A5=00+SA1  A6=01+SA1', 6.5, NOTE_C)
note(d, (19.5, 3.8), '(exact scheme per datasheet; 6 unique addresses)', 6.5, NOTE_C)

titleblock(d, 'ADC MAIN BOARD (PCM1864 x6)', 4, total=8)
d.save(str(_OUT / 'sheet-04-adc-board.svg'))
d.save(str(_OUT / 'sheet-04-adc-board.png'), dpi=110)
print('sheet4 bbox:', d.get_bbox())
