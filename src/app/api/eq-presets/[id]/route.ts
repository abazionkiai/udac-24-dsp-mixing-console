import { NextResponse } from "next/server"
import { z } from "zod"
import { db } from "@/lib/db"

export const dynamic = "force-dynamic"

function tryParseJson<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

const updatePresetSchema = z.object({
  name: z.string().min(1).max(80).optional(),
  description: z.string().max(1000).nullable().optional(),
  bands: z
    .array(z.number().min(-15).max(15))
    .length(31, "bands must contain exactly 31 values")
    .optional(),
  range: z.union([z.literal(12), z.literal(15)]).optional(),
})

type RouteContext = { params: Promise<{ id: string }> }

export async function PUT(req: Request, { params }: RouteContext) {
  try {
    const { id } = await params
    const body: unknown = await req.json().catch(() => null)
    const parsed = updatePresetSchema.safeParse(body)
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid EQ preset payload", issues: parsed.error.issues },
        { status: 400 },
      )
    }

    const existing = await db.eqPreset.findUnique({ where: { id } })
    if (!existing) {
      return NextResponse.json({ error: "EQ preset not found" }, { status: 404 })
    }

    const { name, description, bands, range } = parsed.data
    const update: {
      name?: string
      description?: string | null
      bands?: string
      range?: number
    } = {}
    if (name !== undefined) update.name = name
    if (description !== undefined) update.description = description
    if (bands !== undefined) update.bands = JSON.stringify(bands)
    if (range !== undefined) update.range = range

    const preset = await db.eqPreset.update({ where: { id }, data: update })
    return NextResponse.json({
      preset: { ...preset, bands: tryParseJson<number[]>(preset.bands, []) },
    })
  } catch (error) {
    console.error("PUT /api/eq-presets/[id] failed:", error)
    return NextResponse.json(
      { error: "Failed to update EQ preset" },
      { status: 500 },
    )
  }
}

export async function DELETE(_req: Request, { params }: RouteContext) {
  try {
    const { id } = await params
    const preset = await db.eqPreset.findUnique({ where: { id } })
    if (!preset) {
      return NextResponse.json({ error: "EQ preset not found" }, { status: 404 })
    }
    if (preset.category === "factory") {
      return NextResponse.json(
        { error: "Factory presets are locked" },
        { status: 403 },
      )
    }
    await db.eqPreset.delete({ where: { id } })
    return NextResponse.json({ ok: true, id })
  } catch (error) {
    console.error("DELETE /api/eq-presets/[id] failed:", error)
    return NextResponse.json(
      { error: "Failed to delete EQ preset" },
      { status: 500 },
    )
  }
}
