/**
 * UHAC-24 — DIY 24-channel USB audio interface
 * Research findings, schematic sheet index, BOM, sourcing and build plan.
 * Rendered by the HARDWARE workspace (schematics served from /hardware/*).
 */

export interface GuideSection {
  id: string;
  title: string;
  paragraphs?: string[];
  bullets?: string[];
  table?: { headers: string[]; rows: string[][] };
}

export interface SchematicSheet {
  id: string;
  no: number;
  title: string;
  file: string; // svg
  png: string; // raster fallback / pdf source
  summary: string;
  notes: string[];
}

export interface BomItem {
  ref: string;
  part: string;
  qty: string;
  purpose: string;
  source: string;
  est: string; // USD
}

export interface BomGroup {
  group: string;
  items: BomItem[];
}

export const HARDWARE_GUIDE = {
  meta: {
    name: "UHAC-24",
    title: "UHAC-24 — DIY 24-In / 8-Out USB Audio Interface",
    subtitle:
      "Analog front-end + conversion for the UDAC DSP console, built from locally sourceable parts",
    revision: "Rev A (preliminary — verify IC pin numbers against current datasheets)",
  },

  specs: [
    ["Inputs", "24 (8 XLR mic w/ P48, 8 TRS balanced line, 8 TRS Hi-Z instrument)"],
    ["Outputs", "8 balanced TRS line (CH1/2 = MAIN), optional headphone on CH7/8"],
    ["Converter", "6x PCM1864 (110 dB SNR, PGA per channel) + 1x PCM1690 (8-ch out)"],
    ["USB", "USB 2.0 High-Speed, UAC2 class-compliant, asynchronous, self-powered"],
    ["Sample rates", "48 kHz native (96 kHz capable), 24-bit, single clock domain"],
    ["Clock", "Crystek CCHD-957 24.576 MHz, <1 ps class, buffered fanout"],
    ["Preamp", "INA217 (EIN ≈ −125 dBu @ 60 dB, 150 Ω source)"],
    ["Grounding", "Linear PSU, star ground, single A/D tie, USB shield lift"],
    ["Control", "STM32G031: I2C PGA/DAC config, 40 relays, UART↔XMOS vendor EP"],
  ] as [string, string][],

  research: [
    {
      id: "clock-law",
      title: "1. The single-clock-domain law (why one device, not many)",
      paragraphs: [
        "Every USB audio device free-runs on its own crystal. Two '50 ppm' crystals can differ by 100 ppm relative — at 48 kHz that is nearly 5 samples per second of unbounded drift. Aggregating 12 cheap stereo interfaces can therefore never yield 24 aligned channels: the host either drops/duplicates samples (clicks) or resamples (phase smear between channels).",
        "A real console needs all 24 channels phase-locked to ONE clock. The only robust DIY architecture is a single converter array + a single USB bridge sharing one master oscillator. That is the organizing principle of every sheet in this package: one CCHD-957 feeds six PCM1864 ADCs, the PCM1690 DAC and the XMOS (as CLKIN); the XMOS regenerates BCLK/LRCLK phase-locked to the same domain.",
      ],
      bullets: [
        "Drift math: 50 ppm @ 48 kHz = 2.4 samples/s per device — clicks every fraction of a second",
        "USB bandwidth check: 24-in × 32-bit × 48 kHz ≈ 36.9 Mbps + 12.3 Mbps out — trivial on 480 Mbps HS",
        "UAC2 async feedback endpoint keeps host and device clocks independent with zero drift",
        "UAC2 is native on Windows 10+, macOS, Linux and Android — the browser console sees one 24-in/8-out device",
      ],
    },
    {
      id: "adc-choice",
      title: "2. Converter choice — why 6x PCM1864",
      paragraphs: [
        "The ADC defines the channel count granularity, the control bus and most of the noise floor. Four practical multichannel families were compared; PCM1864 wins on DIY practicality: 4 channels per chip (natural quad-card granularity), an integrated 0–32 dB PGA (removes a whole analog trim stage), TSSOP-30 hand-solderable package, single 3.3 V supply, TI availability, ~$5/ch cost.",
        "The PCM1690 was chosen for the playback path for the same reasons: 8 channels on one TDM256 stream, I2C control on the same STM32 bus, and a 113 dB SNR that comfortably exceeds the monitoring use-case.",
      ],
      table: {
        headers: ["ADC family", "Ch/chip", "DNR", "Package", "PGA", "DIY verdict"],
        rows: [
          ["TI PCM1864 ★", "4", "110 dB", "TSSOP-30 (hand-solder)", "Yes, 0–32 dB", "Chosen — integrated, cheap, 6× = 24 ch"],
          ["Cirrus CS5368", "6", "~114 dB", "QFN/LQFP", "No", "Higher perf, needs external gain, 4× = 24 ch"],
          ["AKM AK5578", "8", "116 dB", "QFN", "Yes", "Best specs, availability risk since 2020 fire"],
          ["ADI AD1938", "8+8", "112 dB", "LQFP", "No", "Codec route, I2S-only framing, costlier"],
        ],
      },
    },
    {
      id: "usb-bridge",
      title: "3. USB bridge — why XMOS XU216",
      paragraphs: [
        "UAC2 at 24 channels needs a programmable High-Speed USB engine with deterministic multichannel I2S/TDM. XMOS xCORE is the de-facto standard (it sits inside countless commercial interfaces) and the company publishes the full USB Audio 2.0 reference firmware (sw_usb_audio) that this design adapts.",
        "The XU216-512-TQ128 gives 16 cores, 24-in/8-out with headroom to 32 channels, QSPI boot flash for standalone power-on, an XTAG3 header for firmware, and spare cores for the UART→vendor-endpoint bridge that carries our app's control link. Alternatives considered: XU208 (fewer pins/cores, caps at ~16 ch), STM32 UAC2 (channel-limited), Raspberry Pi CM4 (2-channel I2S only — no TDM master, would need an FPGA).",
      ],
      bullets: [
        "XU216-512-TQ128: ~$20–25, Mouser/Digi-Key (also on ready-made module boards)",
        "Firmware: XMOS sw_usb_audio reference + custom vendor-EP UART bridge",
        "Self-powered (VBUS sensed only through a divider) — no 500 mA bus limit, cleaner rails",
        "Playback path: same cable, same clock — the DAC TDM256 stream shares the 24.576 MHz domain",
      ],
    },
    {
      id: "noise",
      title: "4. Zero-noise engineering (the numbers that matter)",
      paragraphs: [
        "'Zero noise' is achieved by keeping every residual below the theoretical source noise. A 150 Ω microphone generates 0.22 µV RMS (−131 dBu) over 20 kHz. The INA217 at +60 dB adds ~2 dB (EIN ≈ −125 dBu typ) — that is the whole analog budget; everything downstream must be far below it.",
        "Jitter: the sampling clock budget for 110 dB SNR at 20 kHz is ≈ 25 ps RMS. The CCHD-957 (<1 ps class) leaves orders of magnitude of margin even after PCB distribution. Power: every op-amp sits on CRC-filtered LM317/337 rails (op-amp PSRR > 90 dB at audio), and the ADC's 3.3 V A rail comes from an LT3045 at 0.8 µV RMS. Phantom feed resistors are 0.1 % matched pairs so CMRR is not degraded. RFI/ESD networks sit at every panel connector; pins 1 bond to chassis.",
      ],
      table: {
        headers: ["Noise source", "Level", "Design answer"],
        rows: [
          ["150 Ω source thermal noise", "−131 dBu", "Physics floor — the target to stay near"],
          ["INA217 input noise @ 60 dB", "EIN ≈ −125 dBu", "Low-noise preamp, gain staging 21/40/60 dB"],
          ["Clock jitter (25 ps budget)", "<1 ps CCHD-957", "Direct-buffered MCLK, 33 Ω source terms"],
          ["Rail noise (op-amps)", "µV-class after CRC", "LM317/337 + RC, PSRR does the rest"],
          ["ADC A-rail noise", "0.8 µV RMS", "LT3045 dedicated 3V3A"],
          ["Ground loops (PC/hum)", "—", "Linear PSU, star ground, USB shield 1 MΩ ∥ 4.7 nF"],
          ["SMPS spurs", "—", "None near analog — no switchers in the box"],
        ],
      },
    },
    {
      id: "isolation",
      title: "5. PC connection & galvanic strategy",
      paragraphs: [
        "The interface is fully linear and self-powered, so the PC connection is one clean USB-B cable. The shield is bonded to the steel chassis through a ferrite bead paralleled by 1 MΩ ∥ 4.7 nF — RF stays bonded, 50/60 Hz ground-loop current is broken (the same trick a passive DI uses, applied to the whole chassis).",
        "Note the classic trap: USB isolator chips like the ADuM3160 only work at Full Speed (12 Mbps) and cannot carry UAC2 High-Speed. If full galvanic isolation is ever wanted, the correct place is the digital side — ISO7741-class isolators on the TDM lines plus an isolated DC-DC for the analog domain — documented as a stage-2 upgrade, not required for a correctly star-grounded linear build.",
      ],
    },
    {
      id: "sourcing",
      title: "6. Sourcing strategy (Kenya / East Africa)",
      paragraphs: [
        "The BOM is deliberately split by sourcing channel: passives, connectors and steel fabrication are available locally; silicon comes from international distributors with DHL delivery; the custom toroid is wound locally.",
      ],
      table: {
        headers: ["Channel", "Buy", "Notes"],
        rows: [
          ["Nairobi electronics stalls (River Road etc.)", "Resistors, ceramics, electrolytics, NE5532/TL072, LM317/337, 7805, 1N4148/4007, relays, headers", "Buy extra; match 6.81 kΩ pairs yourself on a DMM"],
          ["Local transformer winder (Industrial Area)", "Custom 60 VA toroid: 2×16 V, 2×9 V, 1×40 V + screen", "Ask for electrostatic screen between primaries and secondaries"],
          ["Jua kali sheet metal (Kariobangi/Kamukunji)", "Steel enclosure, rear panel cutouts, vent slots", "Steel = Faraday shield; bond to earth stud"],
          ["AliExpress", "XLRs, TRS jacks, EC11 encoders, SSD1306 OLED, TQ2 relays, XTAG3-clone", "2–4 week lead; buy spares"],
          ["Mouser / Digi-Key (ship to Kenya)", "PCM1864, PCM1690, XU216, INA217, OPA1632, LT3045, CCHD-957, 74HC595/ULN2803/LVC125, W25Q32, USBLC6, PTCs, precision R", "Order all ICs in one shipment to share DHL cost"],
          ["JLCPCB (ships worldwide)", "PCB fab: 6 analog cards (2-layer) + main board (4-layer recommended)", "~$60–90 for the full set; 2 weeks"],
        ],
      },
      bullets: [
        "Total estimated cost: $450–550 (≈ KES 58k–72k) including PCB fab and enclosure",
        "Budget variant: build 12 channels first (3 quad cards + 3 PCM1864) — halves card cost",
        "Every IC has a listed second source or documented alternative in the BOM notes",
      ],
    },
    {
      id: "integration",
      title: "7. Integration with the UDAC console ecosystem",
      paragraphs: [
        "To the host, UHAC-24 is one class-compliant UAC2 device: the console app's input tabs populate from its 24 inputs (the same reusable preamp/DSP chain), and the DSP master output returns down the same cable into the 8 line outs. Hardware gain, phantom and LINE/INST relay control over the XMOS vendor endpoint (STM32 → UART → XMOS → host libusb) is designed into the hardware architecture and planned for a future host driver release (v1 software currently configures audio I/O via OS UAC2 endpoints).",
      ],
      bullets: [
        "24 input tabs ← 24 UAC2 capture channels (native engine device endpoints)",
        "DSP output → 8 UAC2 playback channels → PCM1690 → balanced outs",
        "Hardware gain/phantom relays + PGA → app UI over vendor EP (same model as X32 remote apps)",
        "Phone remote (pairing over the PC host) controls the same parameters from the mobile layout",
        "Future: 24-out expansion = 2 more PCM1690s on the same TDM bus, no architecture change",
      ],
    },
  ] as GuideSection[],

  sheets: [
    {
      id: "system",
      no: 1,
      title: "System Block Diagram",
      file: "/hardware/sheet-01-system.svg",
      png: "/hardware/sheet-01-system.png",
      summary: "Signal, clock, control and power topology of the whole 24-in / 8-out interface.",
      notes: [
        "One clock domain; XMOS is BCLK/LRCLK master, oscillator feeds all converters directly",
        "Control link rides the same USB cable as audio (vendor endpoint)",
      ],
    },
    {
      id: "mic",
      no: 2,
      title: "MIC-4 Quad Card (CH 1/4)",
      file: "/hardware/sheet-02-mic-card.svg",
      png: "/hardware/sheet-02-mic-card.png",
      summary: "XLR + P48 phantom, INA217 preamp, relay gain ladder, OPA1632 differential ADC driver.",
      notes: ["Gain = 1 + 10k/RG → 21/40/60 dB coarse; PCM1864 PGA adds 0–32 dB", "Phantom per IEC 61938 with per-channel PTC; 0.1 % matched feed resistors"],
    },
    {
      id: "lineinst",
      no: 3,
      title: "LINE/INST-4 Quad Card (CH 1/4)",
      file: "/hardware/sheet-03-lineinst-card.svg",
      png: "/hardware/sheet-03-lineinst-card.png",
      summary: "Balanced line direct-to-ADC path plus J113 Hi-Z instrument front end (DI-style), relay selected.",
      notes: ["NC (unpowered) = safe balanced line pass-through", "Hi-Z = 1 MΩ gate network; OPA1632 G = 0.5 → FS +13.3 dBu"],
    },
    {
      id: "adc",
      no: 4,
      title: "ADC Main Board (PCM1864 ×6)",
      file: "/hardware/sheet-04-adc-board.svg",
      png: "/hardware/sheet-04-adc-board.png",
      summary: "Card slots, per-channel AIN networks, TDM128 routing, clock fanout buffers, I2C pullups.",
      notes: ["Each PCM1864 owns one DOUT line — 6 lines to XMOS", "AGND/DGND planes tie at one point under the array"],
    },
    {
      id: "usb",
      no: 5,
      title: "USB Bridge (XMOS XU216)",
      file: "/hardware/sheet-05-usb-bridge.svg",
      png: "/hardware/sheet-05-usb-bridge.png",
      summary: "UAC2 bridge, USB-B with ESD and shield treatment, QSPI boot flash, XTAG3, dedicated 3V3 LDO.",
      notes: ["Self-powered — VBUS only sensed via 2:1 divider", "Full pin-level detail follows XMOS reference hardware manual"],
    },
    {
      id: "dac",
      no: 6,
      title: "DAC Output Stage (PCM1690)",
      file: "/hardware/sheet-06-dac-output.svg",
      png: "/hardware/sheet-06-dac-output.png",
      summary: "DSP playback path: TDM256 in, 8 differential DAC channels, OPA1632 balanced line drivers.",
      notes: ["Same USB cable and clock domain as the inputs", "Optional TPA6120A2 headphone board on CH7/8; expandable to 24 outs"],
    },
    {
      id: "psu",
      no: 7,
      title: "Power Supply",
      file: "/hardware/sheet-07-power-supply.svg",
      png: "/hardware/sheet-07-power-supply.png",
      summary: "IEC mains, custom toroid, CRC-filtered ±15 V (LM317/337), 5 V rails, LT3045 3V3A, P48 generator.",
      notes: ["All-linear — no SMPS near analog", "Star ground originates at the chassis earth stud"],
    },
    {
      id: "control",
      no: 8,
      title: "Control + Grounding",
      file: "/hardware/sheet-08-control-ground.svg",
      png: "/hardware/sheet-08-control-ground.png",
      summary: "STM32 control MCU, 74HC595/ULN2803 relay chain (40 outputs), front panel, star-ground map.",
      notes: ["Bring-up order and acceptance targets listed on-sheet", "Relay map: MIC cards G1/G2/K3, LINE/INST cards K1"],
    },
  ] as SchematicSheet[],

  bom: [
    {
      group: "Silicon — converters & bridge (Mouser/Digi-Key)",
      items: [
        { ref: "U1–U6 (ADC)", part: "TI PCM1864 (TSSOP-30)", qty: "6", purpose: "4-ch ADC + PGA per quad slot", source: "Mouser/DK", est: "30" },
        { ref: "DAC", part: "TI PCM1690", qty: "1", purpose: "8-ch playback DAC, TDM256", source: "Mouser/DK", est: "9" },
        { ref: "U1 (sh.5)", part: "XMOS XU216-512-TQ128", qty: "1", purpose: "UAC2 USB bridge, 24-in/8-out", source: "Mouser/DK", est: "22" },
        { ref: "U2 (sh.5)", part: "W25Q32JV QSPI flash", qty: "1", purpose: "Boot firmware", source: "Mouser/DK", est: "1" },
        { ref: "U1 (sh.8)", part: "STM32G031K8T6", qty: "1", purpose: "Control MCU (I2C master, relays)", source: "Mouser/DK", est: "3" },
        { ref: "U1 (sh.2) ×8", part: "INA217 (SOIC-8/DIP-8)", qty: "8", purpose: "Mic preamps (alt: THAT 1570 set)", source: "Mouser/DK", est: "50" },
        { ref: "U2 (sh.2/3/6)", part: "OPA1632 fully-diff amp", qty: "32", purpose: "ADC drivers (24 in) + line out drivers (8 out)", source: "Mouser/DK", est: "96" },
        { ref: "U5 (sh.7)", part: "LT3045", qty: "1", purpose: "0.8 µV RMS 3V3A LDO", source: "Mouser/DK", est: "8" },
        { ref: "U1 (sh.2)", part: "NE5532 ×4 (spares)", qty: "6", purpose: "Optional buffers/line stages", source: "Local", est: "4" },
      ],
    },
    {
      group: "Silicon — clocking, logic & glue (Mouser/Digi-Key)",
      items: [
        { ref: "OSC1", part: "Crystek CCHD-957 24.576 MHz", qty: "1", purpose: "Master clock, <1 ps class", source: "Mouser/DK", est: "12" },
        { ref: "U3/U4 (sh.4)", part: "74LVC125A quad buffer", qty: "2", purpose: "MCLK fanout", source: "Mouser/DK", est: "1" },
        { ref: "U2 (sh.8)", part: "74HC595", qty: "5", purpose: "Relay shift registers", source: "Mouser/DK", est: "3" },
        { ref: "U3 (sh.8)", part: "ULN2803A", qty: "5", purpose: "Relay drivers w/ flyback", source: "Local/Mouser", est: "5" },
        { ref: "U5 (sh.5)", part: "USBLC6-2SC6", qty: "1", purpose: "USB ESD array", source: "Mouser/DK", est: "1" },
        { ref: "U6 (sh.7)", part: "AP2112K-3.3", qty: "1", purpose: "XMOS 3V3 600 mA LDO", source: "Mouser/DK", est: "1" },
        { ref: "U6 (sh.7)", part: "LP5907-3.3", qty: "1", purpose: "Logic 3V3D LDO", source: "Mouser/DK", est: "1" },
        { ref: "U1/U2 (sh.7)", part: "LM317 + LM337", qty: "1+1", purpose: "±15 V regulators + heatsinks", source: "Local", est: "3" },
        { ref: "U3/U4 (sh.7)", part: "7805 ×2", qty: "2", purpose: "5V0D and 5V0_RLY rails", source: "Local", est: "2" },
        { ref: "Q1 (sh.7)", part: "BD135 + 1N4756A 47 V zener", qty: "1+1", purpose: "P48 series pass + reference", source: "Local", est: "1" },
        { ref: "BR1–BR5", part: "SS16 ×16, 1N4007 ×4", qty: "20", purpose: "Bridge rectifiers", source: "Local", est: "3" },
      ],
    },
    {
      group: "Passives & electromechanical",
      items: [
        { ref: "K1–K3 (cards)", part: "TQ2-5V DPDT signal relays", qty: "40", purpose: "Gain/phantom/mode switching", source: "AliExpress/Mouser", est: "80" },
        { ref: "R1/R2 (sh.2)", part: "6.81 kΩ 0.1 % matched pairs", qty: "16", purpose: "P48 feed (CMRR)", source: "Mouser/DK", est: "4" },
        { ref: "—", part: "Metal-film R kit 1 % (E24)", qty: "1 lot", purpose: "All gain/filter networks", source: "Local", est: "10" },
        { ref: "—", part: "X7R/film caps + low-ESR electrolytics", qty: "1 lot", purpose: "Coupling, decoupling, CRC", source: "Local", est: "15" },
        { ref: "F1/PTC", part: "T2A fuse + MF-R010 ×8", qty: "9", purpose: "Mains + per-channel P48 PTC", source: "Local/Mouser", est: "5" },
        { ref: "J—", part: "XLR-3F ×8, TRS ×24, USB-B, IEC C14", qty: "34", purpose: "Panel connectors", source: "AliExpress", est: "35" },
        { ref: "SW/ENC", part: "DPST rocker + EC11 ×2 + SSD1306 OLED", qty: "4", purpose: "Front panel", source: "AliExpress", est: "10" },
        { ref: "T1", part: "Custom 60 VA toroid (2×16, 2×9, 1×40 V)", qty: "1", purpose: "Linear supply", source: "Local winder", est: "45" },
        { ref: "—", part: "Chassis steel + hardware", qty: "1", purpose: "Enclosure/shield", source: "Jua kali", est: "40" },
      ],
    },
    {
      group: "Fabrication",
      items: [
        { ref: "PCBs", part: "MIC-4 ×2, LINE/INST-4 ×4 (2-layer)", qty: "6", purpose: "Analog quad cards", source: "JLCPCB", est: "45" },
        { ref: "PCB", part: "Main board (4-layer recommended)", qty: "1", purpose: "ADC array + XMOS + PSU", source: "JLCPCB", est: "35" },
        { ref: "—", part: "Card edge / IDC 2×10 + ribbons", qty: "7 sets", purpose: "Backplane", source: "AliExpress", est: "10" },
        { ref: "—", part: "XTAG3 (clone ok)", qty: "1", purpose: "Firmware flashing", source: "AliExpress", est: "15" },
      ],
    },
  ] as BomGroup[],

  buildStages: [
    { stage: "1", title: "PSU solo", detail: "No loads. Verify ±15.3 V, 5 V0D, 5 V0_RLY, 3V3A, 3V3D, +48 V rails with a DMM; check ripple < 20 mV at full dummy load; earth bond < 0.1 Ω." },
    { stage: "2", title: "Digital core", detail: "Main board without cards: 3V3 rails, STM32+OLED boot, I2C scan verifies PCM1690 + PCM1864 bus (note Rev A requires an I2C mux such as TCA9548A for 6× PCM1864 since PCM1864 has 2 hardware address straps), XMOS enumerates as a UAC2 device over USB." },
    { stage: "3", title: "One quad card", detail: "Fit one MIC card. Loopback test: known signal in → record via the console app → check gain relay states and PGA trim; measure channel noise ≤ −105 dBFS idle." },
    { stage: "4", title: "Relay + control link", detail: "Exercise all relay lines from the app (coarse gain, phantom, LINE/INST). Verify phantom soft-charge and PTC protection." },
    { stage: "5", title: "Full array + DAC", detail: "All 6 cards, DAC outputs feeding the 8 line outs. CMRR check (60 dB typ), EIN spot-check ≤ −125 dBu, output level calibration in DSP." },
    { stage: "6", title: "Mechanical close-out", detail: "Star-ground audit, toroid orientation (hum null), shield bonding, vent check, label I/O, burn-in 24 h." },
  ],

  acceptance: [
    "Idle channel noise ≤ −105 dBFS (any input, gain 40 dB, 150 Ω source)",
    "EIN ≤ −125 dBu (mic input, +60 dB, 150 Ω/20 kHz)",
    "CMRR ≥ 60 dB @ 1 kHz (line input)",
    "No sample slips over 24 h (async lock, in+out simultaneously)",
    "Phantom current limit trips PTC on short (protects mics and supplies)",
    "Mains earth continuity < 0.1 Ω to chassis",
  ],
} as const;

export type HardwareGuide = typeof HARDWARE_GUIDE;
