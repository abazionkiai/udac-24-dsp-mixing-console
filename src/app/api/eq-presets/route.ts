import { NextResponse } from "next/server"
import { z } from "zod"
import { guardApiMutation } from "@/lib/apiGuard"
import { db } from "@/lib/db"
import { ensureSeedData } from "@/lib/seed"

export const dynamic = "force-dynamic"

function tryParseJson<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

const createPresetSchema = z.object({
  name: z.string().min(1).max(80),
  description: z.string().max(1000).nullable().optional(),
  bands: z
    .array(z.number().min(-15).max(15))
    .length(31, "bands must contain exactly 31 values"),
  range: z.union([z.literal(12), z.literal(15)]).optional(),
})

export async function GET() {
  try {
    await ensureSeedData()
    const presets = await db.eqPreset.findMany({ orderBy: { name: "asc" } })
    return NextResponse.json({
      presets: presets.map((preset) => ({
        ...preset,
        bands: tryParseJson<number[]>(preset.bands, []),
      })),
    })
  } catch (error) {
    console.error("GET /api/eq-presets failed:", error)
    return NextResponse.json(
      { error: "Failed to load EQ presets" },
      { status: 500 },
    )
  }
}

export async function POST(req: Request) {
  const blocked = guardApiMutation(req)
  if (blocked) return blocked
  try {
    const body: unknown = await req.json().catch(() => null)
    const parsed = createPresetSchema.safeParse(body)
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid EQ preset payload", issues: parsed.error.issues },
        { status: 400 },
      )
    }

    const { name, description, bands, range } = parsed.data
    const preset = await db.eqPreset.create({
      data: {
        name,
        description: description ?? undefined,
        category: "user",
        range: range ?? 12,
        bands: JSON.stringify(bands),
      },
    })

    return NextResponse.json(
      {
        preset: {
          ...preset,
          bands: tryParseJson<number[]>(preset.bands, []),
        },
      },
      { status: 201 },
    )
  } catch (error) {
    console.error("POST /api/eq-presets failed:", error)
    return NextResponse.json(
      { error: "Failed to create EQ preset" },
      { status: 500 },
    )
  }
}
