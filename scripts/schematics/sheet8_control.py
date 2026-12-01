"""UHAC-24 Sheet 8: Control MCU, relay drive chain, front panel + grounding map."""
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

note(d, (0, 24.0), 'CONTROL + GROUNDING  -  STM32 / RELAY CHAIN / FRONT PANEL / STAR MAP', 12, '#111827')
note(d, (0, 22.8), 'STM32 = sole I2C master (ADC PGA + DAC config)  |  74HC595/ULN2803 chain drives 40 relays  |  UART-vendor-EP link to PC', 8, NOTE_C)

# ================= STM32 =================
u1 = icbox(d, 4.5, 15, 5, 7.5, 'U1\nSTM32\nG031K8',
           left=[('E1A', 21.2), ('E1B', 20.5), ('E2A', 19.5), ('E2B', 18.8)],
           right=[('TX', 21.2), ('RX', 20.5), ('SER', 19.2), ('SRCK', 18.4), ('RCK', 17.6)],
           top=[('3V3', 6.0), ('NRST', 8.0)],
           bottom=[('SDA', 5.2), ('SCL', 6.2), ('SWD', 7.2)], pinsize=6.5)
wire(d, (6.0, 22.5), (6.0, 22.85), V33D)
flag(d, (6.0, 22.85), '3V3D', V33D, up=True)
net_right(d, (9.6, 21.2), 'TX -> XMOS (sh.5)', WIRE, 6.5)
wire(d, (9.5, 21.2), (10.0, 21.2))
net_right(d, (9.6, 20.5), 'RX <- XMOS (sh.5)', WIRE, 6.5)
wire(d, (9.5, 20.5), (10.0, 20.5))
# SWD
wire(d, (7.2, 14.5), (7.2, 11.2))
net_left(d, (7.15, 11.2), 'SWD (flash/debug)', WIRE, 6.5)

# ================= ENCODERS =================
s1 = icbox(d, 0.5, 19.8, 1.8, 2.0, 'SW1\nEC11',
           right=[('A', 21.2), ('B', 20.5)], pinsize=6)
s2 = icbox(d, 0.5, 17.9, 1.8, 2.0, 'SW2\nEC11',
           right=[('A', 19.5), ('B', 18.8)], pinsize=6)
wire(d, (2.8, 21.2), (4.0, 21.2))
wire(d, (2.8, 20.5), (4.0, 20.5))
wire(d, (2.8, 19.5), (4.0, 19.5))
wire(d, (2.8, 18.8), (4.0, 18.8))
note(d, (0.3, 17.0), 'C (common) -> GND; internal pullups;', 6.5, NOTE_C)
note(d, (0.3, 16.5), '10nF + 100R debounce each contact', 6.5, NOTE_C)

# ================= OLED (I2C) =================
u4 = icbox(d, 5.0, 12.0, 2.0, 2.0, 'U4\nOLED',
           top=[('SDA', 5.7), ('SCL', 6.7)], left=[('VCC', 12.6), ('GND', 13.2)], pinsize=6)
note(d, (7.8, 11.5), 'SSD1306 0.96" (addr 0x3C)', 6.5, NOTE_C)
wire(d, (5.7, 14.0), (5.7, 14.5))
wire(d, (6.7, 14.0), (6.7, 14.5))
wire(d, (5.0, 12.6), (4.5, 12.6), V33D)
flag(d, (4.5, 12.6), '3V3D', V33D, up=False)
wire(d, (5.0, 13.2), (4.5, 13.2))
gnd(d, (4.5, 13.2))
# SDA/SCL bus flags
wire(d, (5.7, 14.5), (5.7, 15.0))   # STM32 SDA lead
wire(d, (6.7, 14.5), (6.7, 15.0))   # STM32 SCL lead (aligned)
dot(d, (5.7, 14.75))
wire(d, (5.7, 14.75), (5.2, 14.75))
net_left(d, (5.15, 14.75), 'SDA bus (sh.4/6)', WIRE, 6.5)
dot(d, (6.7, 14.75))
wire(d, (6.7, 14.75), (7.6, 14.75))
net_right(d, (7.65, 14.75), 'SCL bus (sh.4/6)', WIRE, 6.5)

# ================= 74HC595 + ULN2803 CHAIN =================
u2 = icbox(d, 13, 15.4, 3, 6.4, 'U2\n74HC595',
           left=[('SER', 19.2), ('SRCK', 18.4), ('RCK', 17.6)],
           right=[('Q0', 21.0), ('Q1', 20.3), ('Q2', 19.6), ('Q3', 18.9),
                  ('Q4', 18.2), ('Q5', 17.5), ('Q6', 16.8), ('Q7', 16.1)], pinsize=6)
u3 = icbox(d, 18, 15.4, 3, 6.4, 'U3\nULN2803',
           left=[('I1', 21.0), ('I2', 20.3), ('I3', 19.6), ('I4', 18.9),
                 ('I5', 18.2), ('I6', 17.5), ('I7', 16.8), ('I8', 16.1)],
           right=[('O1', 21.0), ('O2', 20.3), ('O3', 19.6), ('O4', 18.9),
                  ('O5', 18.2), ('O6', 17.5), ('O7', 16.8), ('O8', 16.1)],
           bottom=[('COM', 19.0), ('SUB', 20.2)], pinsize=6)
for qy in (21.0, 20.3, 19.6, 18.9, 18.2, 17.5, 16.8, 16.1):
    wire(d, (16.5, qy), (17.5, qy))
# chain wires from STM32
wire(d, (9.5, 19.2), (12.0, 19.2))
wire(d, (12.0, 19.2), (12.5, 19.2))
wire(d, (9.5, 18.4), (11.4, 18.4))
wire(d, (11.4, 18.4), (11.4, 18.4))
wire(d, (11.4, 18.4), (12.5, 18.4))
wire(d, (9.5, 17.6), (10.8, 17.6))
wire(d, (10.8, 17.6), (10.8, 17.6))
wire(d, (10.8, 17.6), (11.0, 17.6))
wire(d, (11.0, 17.6), (11.0, 17.6))
wire(d, (11.0, 17.6), (12.5, 17.6))
# COM + substrate
wire(d, (19.0, 14.9), (19.0, 14.45), V5R)
flag(d, (19.0, 14.45), '5V_RLY', V5R, up=False)
gnd(d, (20.2, 14.9))
note(d, (16.8, 14.9), 'COM = flyback common (internal diodes)', 6.5, NOTE_C)
# one relay coil driven
rect(d, (23.5, 20.4), (24.5, 21.4), fill='#FEF3C7', lw=1.1, color='#78350F')
note(d, (24.0, 20.9), 'K', 7, '#78350F', halign='center')
wire(d, (24.0, 21.4), (24.0, 21.8), V5R)
flag(d, (24.0, 21.8), '5V_RLY', V5R)
wire(d, (21.5, 21.0), (22.4, 21.0))
wire(d, (22.4, 21.0), (22.4, 19.9))
wire(d, (22.4, 19.9), (24.0, 19.9))
wire(d, (24.0, 19.9), (24.0, 20.4))
note(d, (21.9, 19.4), 'O1..O8 -> K-DR lines (card coils, sh.2/3)', 6.5, NOTE_C)
note(d, (21.9, 18.85), 'x5 [595+ULN] pairs chained (QH" -> SER)', 6.5, NOTE_C)
note(d, (21.9, 18.3), '= 40 relay outputs total', 6.5, NOTE_C)
note(d, (13.2, 14.9), 'OE# -> GND, MR# -> 3V3D', 6.5, NOTE_C)

# ================= GROUNDING MAP =================
rect(d, (22.0, 12.3), (25.6, 14.3), fill='#FFF7ED', lw=1.5, color='#B45309')
note(d, (23.8, 13.85), 'CHASSIS EARTH', 7.5, '#B45309', halign='center')
note(d, (23.8, 13.3), 'IEC stud; USB shield', 6.5, NOTE_C, halign='center')
note(d, (23.8, 12.85), '(1M // 4.7nF + ferrite)', 6.5, NOTE_C, halign='center')
rect(d, (27.2, 12.3), (31.2, 14.3), fill='#FFF7ED', lw=1.5, color='#B45309')
note(d, (29.2, 13.85), 'STAR BUS (PSU 0V)', 7.5, '#B45309', halign='center')
note(d, (29.2, 13.3), 'single point; all 0V', 6.5, NOTE_C, halign='center')
note(d, (29.2, 12.85), 'returns land here', 6.5, NOTE_C, halign='center')
d.theta = 0
d += elm.Arrow().at((25.6, 13.3)).to((27.2, 13.3)).color('#B45309').linewidth(1.4)
rect(d, (27.2, 9.4), (31.2, 11.4), fill='#F0FDF4', lw=1.5, color='#15803D')
note(d, (29.2, 10.95), 'AGND PLANE', 7.5, '#15803D', halign='center')
note(d, (29.2, 10.4), 'analog cards, +/-15V', 6.5, NOTE_C, halign='center')
note(d, (29.2, 9.95), 'returns, 3V3A', 6.5, NOTE_C, halign='center')
rect(d, (27.2, 6.5), (31.2, 8.5), fill='#F1F5F9', lw=1.5, color='#0F766E')
note(d, (29.2, 8.05), 'DGND PLANE', 7.5, '#0F766E', halign='center')
note(d, (29.2, 7.5), 'XMOS, ADCs, DAC, STM32,', 6.5, NOTE_C, halign='center')
note(d, (29.2, 7.05), '3V3D/5V returns', 6.5, NOTE_C, halign='center')
d.theta = 0
d += elm.Line().at((29.2, 12.3)).to((29.2, 11.4)).color('#15803D').linewidth(1.4)
d += elm.Line().at((29.2, 9.4)).to((29.2, 8.5)).color('#0F766E').linewidth(1.4).linestyle('--')
note(d, (21.3, 9.0), 'single tie under ADC array (sh.4):', 6.5, NOTE_C)
note(d, (21.3, 8.45), 'AGND --(one point)-- DGND', 6.5, NOTE_C)
note(d, (22.0, 6.0), 'PLANES: solid pours, moat around digital section,', 6.5, NOTE_C)
note(d, (22.0, 5.45), 'toroid + bridges at rear, all cables exit one side.', 6.5, NOTE_C)

# ================= NOTES =================
note(d, (0, 11.0), 'CONTROL LINK: STM32 UART <-> XMOS vendor endpoint <-> libusb (PC).', 7, NOTE_C)
note(d, (0, 10.45), 'Our console app sets: coarse gain relays, phantom, LINE/INST mode,', 7, NOTE_C)
note(d, (0, 9.9), 'PCM1864 PGA, PCM1690 config; reads back relay states.', 7, NOTE_C)
note(d, (0, 9.35), 'Meters: computed in the PC app from USB streams (no hardware).', 7, NOTE_C)
note(d, (0, 8.8), 'RELAY MAP (per channel): MIC cards = G1, G2, K3(48V);', 7, NOTE_C)
note(d, (0, 8.25), 'LINE/INST cards = K1 (mode). 8x3 + 16x1 = 40 relays.', 7, NOTE_C)
note(d, (0, 7.7), 'UART 115200-8N1, 3V3 logic; CRC8 on frames; 10Hz status poll.', 7, NOTE_C)
note(d, (0, 4.6), 'BRING-UP ORDER: 1) PSU solo with dummy loads  2) 3V3 rails', 7, NOTE_C)
note(d, (0, 4.05), '3) STM32+OLED+I2C scan (expect 7 addresses)  4) one channel card', 7, NOTE_C)
note(d, (0, 3.5), '5) XMOS+USB (UAC2 device appears)  6) relays  7) full array + DAC', 7, NOTE_C)
note(d, (0, 2.95), '8) calibrate: phantom resistors matched 0.1%, offset trim,', 7, NOTE_C)
note(d, (0, 2.4), 'CMRR + EIN check (target: idle EIN <= -125 dBu, ch noise <= -105 dBFS)', 7, NOTE_C)

titleblock(d, 'CONTROL + GROUNDING', 8, total=8)
d.save(str(_OUT / 'sheet-08-control-ground.svg'))
d.save(str(_OUT / 'sheet-08-control-ground.png'), dpi=110)
print('sheet8 bbox:', d.get_bbox())
