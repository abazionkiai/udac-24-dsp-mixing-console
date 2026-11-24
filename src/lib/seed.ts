import { db } from "@/lib/db"

/**
 * Idempotent seed for the Universal Digital Audio Console.
 *
 * Only genuine product content is seeded: the factory 31-band EQ preset
 * library (ISO 1/3-octave, 20 Hz → 20 kHz) and the initialization event.
 * No console state is fabricated — channels come from live hardware inputs
 * and scenes are operator-created.
 * Band gains are stored in the database as JSON strings.
 */
export const ISO_BANDS = [
  20, 25, 31.5, 40, 50, 63, 80, 100, 125, 160, 200, 250, 315, 400, 500, 630,
  800, 1000, 1250, 1600, 2000, 2500, 3150, 4000, 5000, 6300, 8000, 10000,
  12500, 16000, 20000,
] as const

type FactoryPreset = {
  name: string
  description: string
  bands: number[]
}

function zeros(): number[] {
  return Array.from({ length: 31 }, () => 0)
}

/** Linear tilt: +3 dB @ 20 Hz → −3 dB @ 20 kHz (step of −0.2 dB per band). */
function tiltDown(): number[] {
  return Array.from(
    { length: 31 },
    (_, i) => Math.round((3 - 0.2 * i) * 10) / 10,
  )
}

// Notch @ 1 kHz: −12 dB center, −4 dB shoulders at 800 Hz / 1.25 kHz
const notch1k = zeros()
notch1k[16] = -4 // 800 Hz
notch1k[17] = -12 // 1 kHz
notch1k[18] = -4 // 1250 Hz

// Feedback notch @ 2.5 kHz: −10 dB center, −3 dB shoulders at 2 kHz / 3.15 kHz
const antiFeedback25k = zeros()
antiFeedback25k[20] = -3 // 2 kHz
antiFeedback25k[21] = -10 // 2.5 kHz
antiFeedback25k[22] = -3 // 3.15 kHz

export const FACTORY_EQ_PRESETS: FactoryPreset[] = [
  {
    name: "Flat Response",
    description: "Neutral reference — all 31 bands at 0 dB.",
    bands: zeros(),
  },
  {
    name: "Loudness",
    description:
      "Gentle V-curve: +4 dB bass lift, −2 dB mid dip, +3 dB presence, soft treble taper.",
    bands: [
      4, 4, 4, 4, 4, 4, 4, 3, 2, 1.5, 1, 0, -2, -2, -2, 0, 0, 0, 0, 0, 3, 3, 3,
      3, 3, 2.5, 2.5, 2.5, 1.5, 1, 1,
    ],
  },
  {
    name: "V-Shape",
    description: "Smiley curve: +5.5 dB lows, −4 dB mids, +5.5 dB highs.",
    bands: [
      5.5, 5.5, 5.5, 5.5, 5.5, 5.5, 4, 2, 0, -2, -3, -3.5, -4, -4, -4, -4, -4,
      -4, -3, -2, -1, 1, 2.5, 4, 5, 5.5, 5.5, 5.5, 5.5, 5.5, 5,
    ],
  },
  {
    name: "Speech Clarity",
    description:
      "Reduced low-end rumble with a presence lift at 2–5 kHz for intelligibility.",
    bands: [
      -3, -3, -3, -3, -3, -3, -3, -2.5, -2, -2, -2, 0, 0, 0, 0, 0, 0, 0, 0, 0,
      1, 1.5, 2.5, 2.5, 2.5, 1, 0, 0, 0, -1.5, -1.5,
    ],
  },
  {
    name: "Bass Boost",
    description: "Low-frequency emphasis below 100 Hz, unity gain above.",
    bands: [6, 6, 6, 5, 5, 5, 3, 3, ...zeros().slice(8)],
  },
  {
    name: "Air / Presence",
    description: "High-shelf lift above 5 kHz for airy top end.",
    bands: [...zeros().slice(0, 24), 3, 3, 3, 3.5, 3.5, 3, 3],
  },
  {
    name: "Tilt Down (Warm)",
    description: "Linear downward tilt: +3 dB at 20 Hz to −3 dB at 20 kHz.",
    bands: tiltDown(),
  },
  {
    name: "Notch 1 kHz",
    description:
      "Deep −12 dB notch at 1 kHz with −4 dB shoulders at 800 Hz / 1.25 kHz.",
    bands: notch1k,
  },
  {
    name: "Anti-Feedback Notch 2.5k",
    description:
      "−10 dB notch at 2.5 kHz with −3 dB shoulders at 2 kHz / 3.15 kHz.",
    bands: antiFeedback25k,
  },
  {
    name: "Gentle High Cut",
    description:
      "Progressive roll-off above 8 kHz, reaching −12 dB at 20 kHz.",
    bands: [...zeros().slice(0, 27), -3, -6, -9, -12],
  },
]

let seedPromise: Promise<void> | null = null

async function runSeed(): Promise<void> {
  // 1) Factory EQ presets — curated product content for the 31-band rack
  const presetCount = await db.eqPreset.count({
    where: { category: "factory" },
  })
  if (presetCount === 0) {
    await db.eqPreset.createMany({
      data: FACTORY_EQ_PRESETS.map((preset) => ({
        name: preset.name,
        description: preset.description,
        category: "factory",
        range: 12,
        bands: JSON.stringify(preset.bands),
      })),
    })
  }

  // 2) Initialization event
  const eventCount = await db.systemEvent.count({
    where: { source: "system", message: "Console database initialized" },
  })
  if (eventCount === 0) {
    await db.systemEvent.create({
      data: {
        level: "info",
        source: "system",
        message: "Console database initialized",
      },
    })
  }
}

/**
 * Ensures factory data exists. Safe to call on every request: the work runs at
 * most once per process (cached promise), and every step is independently
 * idempotent at the database level.
 */
export function ensureSeedData(): Promise<void> {
  if (!seedPromise) {
    seedPromise = runSeed().catch((err) => {
      seedPromise = null // allow a retry on a later request after a failure
      throw err
    })
  }
  return seedPromise
}
