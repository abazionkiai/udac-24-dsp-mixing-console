import { NextResponse } from "next/server"
import { z } from "zod"
import { guardApiMutation } from "@/lib/apiGuard"
import { db } from "@/lib/db"

export const dynamic = "force-dynamic"

function tryParseJson<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

const updateSceneSchema = z.object({
  name: z.string().min(1).max(80).optional(),
  description: z.string().max(1000).nullable().optional(),
  data: z
    .unknown()
    .refine((v) => v === undefined || (typeof v === "object" && v !== null && !Array.isArray(v)), {
      message: "data must be a JSON object",
    }),
})

type RouteContext = { params: Promise<{ id: string }> }

export async function GET(_req: Request, { params }: RouteContext) {
  try {
    const { id } = await params
    const scene = await db.scene.findUnique({ where: { id } })
    if (!scene) {
      return NextResponse.json({ error: "Scene not found" }, { status: 404 })
    }
    return NextResponse.json({
      scene: { ...scene, dataParsed: tryParseJson<unknown>(scene.data, null) },
    })
  } catch (error) {
    console.error("GET /api/scenes/[id] failed:", error)
    return NextResponse.json({ error: "Failed to load scene" }, { status: 500 })
  }
}

export async function PUT(req: Request, { params }: RouteContext) {
  const blocked = guardApiMutation(req)
  if (blocked) return blocked
  try {
    const { id } = await params
    const body: unknown = await req.json().catch(() => null)
    const parsed = updateSceneSchema.safeParse(body)
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid scene payload", issues: parsed.error.issues },
        { status: 400 },
      )
    }

    const existing = await db.scene.findUnique({ where: { id } })
    if (!existing) {
      return NextResponse.json({ error: "Scene not found" }, { status: 404 })
    }
    if (existing.isLocked || existing.category === "factory") {
      return NextResponse.json(
        { error: "Factory scenes are locked" },
        { status: 403 },
      )
    }

    const { name, description, data } = parsed.data
    const update: {
      name?: string
      description?: string | null
      data?: string
      graphRevision?: number
    } = {}
    if (name !== undefined) update.name = name
    if (description !== undefined) update.description = description
    if (data !== undefined) {
      update.data = JSON.stringify(data)
      const graphRevision = (data as Record<string, unknown>).graphRevision
      if (typeof graphRevision === "number") {
        update.graphRevision = graphRevision
      }
    }

    const scene = await db.scene.update({ where: { id }, data: update })
    return NextResponse.json({
      scene: { ...scene, dataParsed: tryParseJson<unknown>(scene.data, null) },
    })
  } catch (error) {
    console.error("PUT /api/scenes/[id] failed:", error)
    return NextResponse.json({ error: "Failed to update scene" }, { status: 500 })
  }
}

export async function DELETE(req: Request, { params }: RouteContext) {
  const blocked = guardApiMutation(req)
  if (blocked) return blocked
  try {
    const { id } = await params
    const scene = await db.scene.findUnique({ where: { id } })
    if (!scene) {
      return NextResponse.json({ error: "Scene not found" }, { status: 404 })
    }
    if (scene.isLocked || scene.category === "factory") {
      return NextResponse.json(
        { error: "Factory scenes are locked" },
        { status: 403 },
      )
    }
    await db.scene.delete({ where: { id } })
    return NextResponse.json({ ok: true, id })
  } catch (error) {
    console.error("DELETE /api/scenes/[id] failed:", error)
    return NextResponse.json({ error: "Failed to delete scene" }, { status: 500 })
  }
}
