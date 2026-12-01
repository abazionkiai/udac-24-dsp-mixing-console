"""UHAC-24 Sheet 5: XMOS XU216 UAC2 USB bridge."""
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

note(d, (0, 22.0), 'USB BRIDGE  -  XMOS XU216-512-TQ128  (UAC2, 24-IN / 8-OUT)', 12, '#111827')
note(d, (0, 21.4), 'asynchronous UAC2, class-compliant (Win10+/macOS/Linux/Android)  |  single clock domain  |  vendor EP carries control link', 8, NOTE_C)

# ================= XMOS =================
xm = icbox(d, 12, 7, 8, 11, 'U1\nXU216-512\nTQ128',
           left=[('D_A1', 16.5), ('D_A2', 15.5), ('D_A3', 14.5), ('D_A4', 13.5),
                 ('D_A5', 12.5), ('D_A6', 11.5), ('CLKIN', 9.5), ('UART_RX', 8.3), ('UART_TX', 7.6)],
           right=[('USB_DP', 17.2), ('USB_DM', 16.2), ('TDM_DAC', 14.3), ('BCLK_DAC', 13.3),
                  ('LRCLK_DAC', 12.3), ('SCK_OUT', 10.8), ('LRCK_OUT', 9.8), ('VBUS_SENSE', 8.3)],
           top=[('3V3', 15.0), ('1V2', 17.0)],
           bottom=[('QSPI', 15.0), ('JTAG', 12.0), ('BOOT', 9.5)], pinsize=6)
# left nets (from ADCs / clock / STM32)
for py, nm in [(16.5, 'DOUT_A1'), (15.5, 'DOUT_A2'), (14.5, 'DOUT_A3'), (13.5, 'DOUT_A4'),
               (12.5, 'DOUT_A5'), (11.5, 'DOUT_A6')]:
    wire(d, (11.5, py), (11.0, py))
    net_left(d, (10.95, py), nm + ' (sh.4)', WIRE, 6.5)
wire(d, (11.5, 9.5), (11.0, 9.5))
net_left(d, (10.95, 9.5), 'CLKIN 24.576M (sh.4)', WIRE, 6.5)
wire(d, (11.5, 8.3), (11.0, 8.3))
net_left(d, (10.95, 8.3), 'UART_TX (sh.8)', WIRE, 6.5)
wire(d, (11.5, 7.6), (11.0, 7.6))
net_left(d, (10.95, 7.6), 'UART_RX (sh.8)', WIRE, 6.5)
# right nets
for py, nm in [(14.3, 'TDM_DAC (sh.6)'), (13.3, 'BCLK_DAC 12.288M (sh.6)'), (12.3, 'LRCLK_DAC (sh.6)'),
               (10.8, 'SCK 6.144M bus (sh.4)'), (9.8, 'LRCK 48k bus (sh.4)')]:
    wire(d, (20.5, py), (21.0, py))
    net_right(d, (21.05, py), nm, WIRE, 6.5)
wire(d, (20.5, 8.3), (21.0, 8.3))
net_right(d, (21.05, 8.3), 'VBUS_SENSE (R1/R2 tap)', WIRE, 6.5)
# power
wire(d, (15.0, 18.5), (15.0, 18.85), V33D)
flag(d, (15.0, 18.85), '3V3_XMOS', V33D, up=True)
note(d, (16.3, 19.3), 'core 1V2: on-chip regulator + decouple per', 6.5, NOTE_C)
note(d, (16.3, 18.8), 'XCORE-200 hardware manual (verify pins)', 6.5, NOTE_C)

# ================= USB-B CONNECTOR =================
j2 = icbox(d, 28.5, 13.5, 2.5, 5.5, 'J2\nUSB-B',
           left=[('VBUS', 18.4), ('D+', 17.2), ('D-', 16.2), ('SH', 14.2)], pinsize=7)
# VBUS: PTC + TVS + 2:1 sense divider (self-powered: sense only)
wire(d, (28.0, 18.4), (27.4, 18.4))
res(d, (27.4, 18.4), (26.2, 18.4), 'F2', 'PTC 500mA', WIRE, 6.5)
dot(d, (26.3, 18.4))
wire(d, (26.2, 18.4), (24.2, 18.4))
d += elm.Zener().at((26.3, 18.4)).to((26.3, 19.6)).linewidth(1.2).label('TVS 5V', fontsize=6.5, loc='right')
wire(d, (26.3, 19.6), (27.3, 19.6))
gnd(d, (27.3, 19.6))
wire(d, (24.2, 18.4), (24.2, 18.6))
d.theta = 0
d += elm.RBox().at((24.2, 18.6)).to((24.2, 19.6)).label('R1 47k', fontsize=6.5, loc='right')
dot(d, (24.2, 19.6))
wire(d, (24.2, 19.6), (24.4, 19.6))
res(d, (24.4, 19.6), (25.6, 19.6), 'R2', '47k')
gnd(d, (25.6, 19.6))
net_left(d, (24.15, 19.6), 'VBUS_SENSE', WIRE, 6.5)
note(d, (21.6, 20.2), 'divider 2:1 -> 3V3-safe sense', 6.5, NOTE_C)

# D+/D- via ESD array (rows aligned with XMOS and J2)
u5 = icbox(d, 22.5, 15.0, 2.2, 2.7, 'U5\nUSBLC6',
           left=[('D+', 17.2), ('D-', 16.2)],
           right=[('D+o', 17.2), ('D-o', 16.2)],
           top=[('VCC', 23.6)], pinsize=6)
wire(d, (20.5, 17.2), (22.0, 17.2))
wire(d, (20.5, 16.2), (22.0, 16.2))
wire(d, (25.2, 17.2), (28.0, 17.2))
wire(d, (25.2, 16.2), (28.0, 16.2))
wire(d, (23.6, 17.7), (23.6, 18.2), V33D)
flag(d, (23.6, 18.2), '3V3D', V33D, up=True)
# shield treatment
wire(d, (28.0, 14.2), (27.2, 14.2))
d.theta = 0
d += elm.RBox().at((27.2, 14.2)).to((26.0, 14.2)).label('FB1 600R bead', fontsize=6.5, loc='top')
dot(d, (25.6, 14.2))
wire(d, (26.0, 14.2), (24.4, 14.2))
d.theta = 0
d += elm.RBox().at((25.6, 14.2)).to((25.6, 13.0)).label('R3 1M', fontsize=6.5, loc='right')
gnd(d, (25.6, 13.0), chassis=True)
d.theta = 0
d += elm.Capacitor().at((24.9, 14.2)).to((24.9, 13.2)).label('C1 4.7nF', fontsize=6.5, loc='left')
dot(d, (24.9, 14.2))
gnd(d, (24.9, 13.2), chassis=True)
note(d, (22.8, 11.9), 'shield: ferrite bead + 1M // 4.7nF to chassis', 6.5, NOTE_C)
note(d, (22.8, 11.35), '(breaks PC ground loops, keeps RF bond)', 6.5, NOTE_C)

# ================= QSPI FLASH =================
fl = icbox(d, 13.5, 2.5, 2.5, 2.5, 'U2\nW25Q32',
           right=[('Q', 3.75)], pinsize=6.5)
wire(d, (15.0, 6.5), (15.0, 5.0))
net_left(d, (14.95, 4.9), 'QSPI bus', WIRE, 6.5)
wire(d, (13.5, 5.0), (13.5, 5.6))
flag(d, (13.5, 5.6), '3V3D', V33D, up=False)
wire(d, (16.0, 3.75), (16.5, 3.75))
net_right(d, (16.55, 3.75), 'QSPI: D[3:0]+CLK+CS#', WIRE, 6.5)
note(d, (17.5, 3.2), '(boot firmware; 1k pullups on CS#/D3 typical per', 6.5, NOTE_C)
note(d, (17.5, 2.65), 'XMOS reference design)', 6.5, NOTE_C)

# ================= XTAG =================
xt = icbox(d, 8.5, 2.0, 2.5, 2.5, 'J3\nXTAG3',
           right=[('J', 3.25)], pinsize=6.5)
wire(d, (12.0, 6.5), (12.0, 5.4))
wire(d, (12.0, 5.4), (11.0, 5.4))
wire(d, (11.0, 5.4), (11.0, 3.25))
wire(d, (11.0, 3.25), (11.0, 3.25))
net_left(d, (10.95, 3.25), 'JTAG', WIRE, 6.5)
wire(d, (11.0, 3.25), (11.0, 3.25))
note(d, (8.0, 1.3), '10-way XMOS XTAG3 header (firmware + debug)', 6.5, NOTE_C)

# ================= 3V3 LDO FOR XMOS =================
u6 = icbox(d, 3.0, 8.0, 3.0, 2.5, 'U6\nAP2112K',
           left=[('IN', 9.25)], right=[('OUT', 9.25)], bottom=[('GND', 4.5)], pinsize=6.5)
wire(d, (3.0, 9.25), (2.2, 9.25))
net_left(d, (2.15, 9.25), '5V0D (sh.7)', V5R, 6.5)
wire(d, (6.0, 9.25), (6.8, 9.25), V33D)
dot(d, (6.5, 9.25))
cap(d, (6.5, 9.25), (6.5, 8.2), 'C2', '22uF', V33D, 6.5, pol=True)
gnd(d, (6.5, 8.2))
wire(d, (6.8, 9.25), (7.2, 9.25), V33D)
net_right(d, (7.25, 9.25), '3V3_XMOS', V33D, 7)
gnd(d, (4.5, 8.0))
note(d, (2.5, 7.4), '600mA LDO; separate from logic 3V3D', 6.5, NOTE_C)

# ================= NOTES =================
note(d, (0, 5.9), 'UAC2 ASYNC: 24-in + 8-out isochronous + implicit feedback EP; 480Mbps HS.', 7, NOTE_C)
note(d, (0, 5.35), 'USB bandwidth: 24x32bit x 48k = 36.9 Mbps in + 12.3 Mbps out (<< 480).', 7, NOTE_C)
note(d, (0, 4.8), 'Self-powered: VBUS only sensed (500mA PTC + TVS); no bus power draw.', 7, NOTE_C)
note(d, (0, 4.25), 'Firmware: XMOS USB Audio 2.0 reference (sw_usb_audio) + custom UART-to-', 7, NOTE_C)
note(d, (0, 3.7), 'vendor-EP bridge for the control link (STM32 <-> PC app, sheet 8).', 7, NOTE_C)
note(d, (0, 3.15), 'Full pin-level schematic: follow XMOS XCORE-200 USB reference hardware', 7, NOTE_C)
note(d, (0, 2.6), 'manual + XU216 datasheet (this sheet defines system integration).', 7, NOTE_C)

titleblock(d, 'USB BRIDGE (XMOS XU216)', 5, total=8)
d.save(str(_OUT / 'sheet-05-usb-bridge.svg'))
d.save(str(_OUT / 'sheet-05-usb-bridge.png'), dpi=110)
print('sheet5 bbox:', d.get_bbox())
