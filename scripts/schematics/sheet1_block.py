"""UHAC-24 Sheet 1: System block diagram."""
from pathlib import Path
import sys
_HERE = Path(__file__).resolve().parent
_OUT = _HERE.parents[1] / 'public' / 'hardware'
_OUT.mkdir(parents=True, exist_ok=True)
sys.path.insert(0, str(_HERE))
import schemdraw
import schemdraw.elements as elm
from common import begin, titleblock, note, rect, WIRE, NOTE_C

ANALOG_BG = '#F0FDF4'   # mint (analog)
DIG_BG = '#F1F5F9'      # gray (digital)
PWR_BG = '#FFF7ED'      # light amber (power)
CTRL_BG = '#FEF3C7'     # control
AN = '#15803D'          # analog border
DG = '#0F766E'          # digital border
PW = '#B45309'          # power border
CT = '#78350F'          # control border


def block(d, x, y, w, h, title, lines=(), border=DG, fill=DIG_BG, tfs=8.5, bfs=7.2):
    rect(d, (x, y), (x + w, y + h), fill=fill, lw=1.6, color=border)
    note(d, (x + w / 2, y + h - 0.38), title, tfs, border, halign='center')
    for i, ln in enumerate(lines):
        note(d, (x + w / 2, y + h - 0.38 - 0.5 - i * 0.48), ln, bfs, '#374151', halign='center')


def arrow(d, a, b, color=WIRE, label=None, lfs=7.2):
    d.theta = 0
    ln = elm.Arrow().at(a).to(b).color(color).linewidth(1.5)
    if label:
        ln = ln.label(label, fontsize=lfs, color=color, loc='top')
    d += ln


d = begin(unit=2.2, fontsize=8.5)

# ---- Heading
note(d, (0, 15.4), 'UHAC-24  SYSTEM BLOCK DIAGRAM', 13, '#111827')
note(d, (0, 14.8), '24-ch analog-in + 8-ch analog-out -> USB Audio Class 2  |  single clock domain  |  self-powered  |  UDAC console ready', 8.5, NOTE_C)

# ================= SIGNAL ROW =================
y0 = 9.3
block(d, 0, y0, 5.4, 2.6, 'INPUT PANEL', [
    '8 x XLR (MIC, +48V)', '16 x 1/4" TRS', '(LINE balanced or', 'INST Hi-Z 1MOhm)'], AN, ANALOG_BG)

block(d, 7.4, y0, 6.8, 2.6, 'ANALOG QUAD CARDS x 6', [
    '2 x MIC-4: INA217 pre +', 'relays (gain/phantom)',
    '4 x LINE/INST-4: J113', 'Hi-Z buffer / direct diff'], AN, ANALOG_BG)

block(d, 16.2, y0, 5.6, 2.6, 'ADC - PCM1864 x 6', [
    '4 ch/card, 110dB SNR', 'integrated PGA 0-32dB',
    'TDM128 on own DOUT', '(TI, TSSOP-30)'], DG, DIG_BG)

block(d, 23.8, y0, 5.6, 2.6, 'USB BRIDGE - XMOS', [
    'XU216-512-TQ128', 'UAC2 async, 24-bit',
    '24-in / 8-out @ 48k', 'XCORE-200, 16 cores'], DG, DIG_BG)

block(d, 31.4, y0, 5.2, 2.6, 'HOST PC', [
    'UDAC console app', '(this project)',
    '24-in/8-out UAC2 dev', 'Electron host optional'], DG, DIG_BG)

arrow(d, (5.4, y0 + 1.3), (7.4, y0 + 1.3))
arrow(d, (14.2, y0 + 1.3), (16.2, y0 + 1.3), label='24x diff AIN', lfs=7)
arrow(d, (21.8, y0 + 1.3), (23.8, y0 + 1.3), label='6x TDM', lfs=7)
arrow(d, (29.4, y0 + 1.3), (31.4, y0 + 1.3), label='USB 2.0', lfs=7)

# ================= OUTPUT ROW (DSP playback path) =================
yo = 12.0
block(d, 0, yo, 5.4, 2.6, 'OUTPUT PANEL', [
    '8x TRS balanced', 'line outs (CH1/2 MAIN',
    '+ optional XLR)', 'headphone via CH7/8'], AN, ANALOG_BG)
block(d, 7.4, yo, 6.8, 2.6, 'DAC - PCM1690 x1', [
    '8-ch, 113dB SNR, TDM256', 'I2C control (STM32)',
    'OPA1632 balanced drivers', 'expandable to 24 out'], DG, DIG_BG)
d.theta = 0
d += elm.Line().at((26.6, y0 + 2.6)).to((26.6, yo + 1.3)).color(WIRE).linewidth(1.5)
arrow(d, (26.6, yo + 1.3), (14.2, yo + 1.3), label='8-ch TDM (playback)', lfs=7)
arrow(d, (7.4, yo + 1.3), (5.4, yo + 1.3))

# ================= CLOCK ROW =================
yc = 6.6
block(d, 16.2, yc, 5.6, 2.2, 'MASTER CLOCK', [
    'Crystek CCHD-957', '24.576 MHz, <1ps jitter',
    '74LVC125A fanout'], DG, DIG_BG)
block(d, 23.8, yc, 5.6, 2.2, 'PORT CLOCKS (XMOS)', [
    'BCLK 6.144 MHz', 'LRCLK 48 kHz',
    'PLL-locked to CLKIN'], DG, DIG_BG)

arrow(d, (21.8, yc + 1.1), (23.8, yc + 1.1), label='CLKIN', lfs=7)
arrow(d, (18.0, yc + 2.2), (18.0, y0), color='#475569')
note(d, (18.35, 9.05), 'MCLK -> 6 ADCs + DAC', 7, NOTE_C)
arrow(d, (26.6, yc + 2.2), (26.6, y0), color='#475569')
note(d, (26.85, 9.05), 'BCLK+LRCLK -> 6 ADCs', 7, NOTE_C)

# ================= CONTROL ROW =================
yu = 3.4
block(d, 7.4, yu, 6.8, 2.2, 'CONTROL MCU - STM32G031', [
    'sole I2C master: 6x PCM1864', 'config + PGA gain',
    '74HC595 / ULN2803 -> 40 relays'], CT, CTRL_BG)
block(d, 16.2, yu, 5.6, 2.2, 'RELAY CONTROL', [
    'coarse gain 20/40/60dB', 'phantom per channel',
    'LINE/INST mode select'], CT, CTRL_BG)
block(d, 23.8, yu, 5.6, 2.2, 'USB CONTROL LINK', [
    'STM32 UART <-> XMOS', 'vendor EP -> libusb',
    'gain/phantom from app'], CT, CTRL_BG)

arrow(d, (14.2, yu + 1.1), (16.2, yu + 1.1), label='595 chain', lfs=7)
arrow(d, (21.8, yu + 1.1), (23.8, yu + 1.1), label='UART', lfs=7)
arrow(d, (10.2, yu + 2.2), (10.2, y0), color=CT)
note(d, (11.0, yu + 2.35), 'I2C: 6 codec addr + pullups', 7, NOTE_C)
note(d, (7.4, yu - 0.4), 'serial relay chain -> all 6 quad cards (backplane)', 7, NOTE_C)

# ================= POWER ROW =================
yp = 0.2
block(d, 0, yp, 5.4, 2.4, 'MAINS INPUT', [
    'IEC C14 + earth stud', 'T2A fuse, DPST switch',
    'MOV 275V, X2 10nF'], PW, PWR_BG)
block(d, 7.4, yp, 6.8, 2.4, 'CUSTOM TOROID ~60VA', [
    '2x16V (analog)  2x9V (digital)', '+1x40V (phantom)',
    'locally wound (Nairobi winder)'], PW, PWR_BG)
block(d, 16.2, yp, 5.6, 2.4, 'ANALOG RAILS', [
    'LM317/337  +/-15V', 'LT3045  3.3VA (ADC)',
    'CRC filtered'], PW, PWR_BG)
block(d, 23.8, yp, 5.6, 2.4, 'DIGITAL/RLY RAILS', [
    '7805 -> 5V0D + 5V0_RLY', 'LP5907 -> 3V3D',
    'BD135+47V zener -> 48V'], PW, PWR_BG)

arrow(d, (5.4, yp + 1.2), (7.4, yp + 1.2), color=PW)
arrow(d, (14.2, yp + 1.2), (16.2, yp + 1.2), color=PW)
arrow(d, (21.8, yp + 1.2), (23.8, yp + 1.2), color=PW)
arrow(d, (18.0, yp + 2.4), (18.0, yu), color='#B91C1C')
note(d, (18.4, 3.05), '+48V bus -> MIC cards', 7, '#B91C1C')
arrow(d, (9.5, yp + 2.4), (9.5, yu), color=PW)
note(d, (0, yp + 2.65), 'all rails + grounds distributed on backplane (star at PSU)', 7, NOTE_C)

# ================= RIGHT NOTES COLUMN =================
note(d, (31.4, 8.75), 'USB-B receptacle,', 7, NOTE_C)
note(d, (31.4, 8.35), 'self-powered', 7, NOTE_C)
note(d, (31.4, 7.95), '(VBUS sense only)', 7, NOTE_C)
note(d, (31.4, 7.35), 'GROUNDING', 8, '#0F766E')
note(d, (31.4, 6.9), 'single star point at PSU 0V;', 7, NOTE_C)
note(d, (31.4, 6.5), 'AGND/DGND joined under ADC', 7, NOTE_C)
note(d, (31.4, 6.1), 'array; USB shield -> chassis', 7, NOTE_C)
note(d, (31.4, 5.7), 'via 1M // 4.7nF + ferrite;', 7, NOTE_C)
note(d, (31.4, 5.3), 'steel enclosure = shield,', 7, NOTE_C)
note(d, (31.4, 4.9), 'bonded to mains earth.', 7, NOTE_C)

titleblock(d, 'SYSTEM BLOCK DIAGRAM', 1, total=8)
d.save(str(_OUT / 'sheet-01-system.svg'))
d.save(str(_OUT / 'sheet-01-system.png'), dpi=110)
print('sheet1 saved, bbox:', d.get_bbox())
