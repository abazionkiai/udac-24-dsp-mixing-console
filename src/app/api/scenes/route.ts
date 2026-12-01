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

const createSceneSchema = z.object({
  name: z.string().min(1).max(80),
  description: z.string().max(1000).nullable().optional(),
  data: z
    .unknown()
    .refine((v) => typeof v === "object" && v !== null && !Array.isArray(v), {
      message: "data must be a JSON object",
    }),
})

export async function GET() {
  try {
    await ensureSeedData()
    const scenes = await db.scene.findMany({ orderBy: { updatedAt: "desc" } })
    return NextResponse.json({
      scenes: scenes.map((scene) => ({
        ...scene,
        dataParsed: tryParseJson<unknown>(scene.data, null),
      })),
    })
  } catch (error) {
    console.error("GET /api/scenes failed:", error)
    return NextResponse.json({ error: "Failed to load scenes" }, { status: 500 })
  }
}

export async function POST(req: Request) {
  const blocked = guardApiMutation(req)
  if (blocked) return blocked
  try {
    const body: unknown = await req.json().catch(() => null)
    const parsed = createSceneSchema.safeParse(body)
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid scene payload", issues: parsed.error.issues },
        { status: 400 },
      )
    }

    const { name, description, data } = parsed.data
    const dataObj = data as Record<string, unknown>
    const graphRevision =
      typeof dataObj.graphRevision === "number" ? dataObj.graphRevision : 1

    const scene = await db.scene.create({
      data: {
        name,
        description: description ?? undefined,
        category: "user",
        data: JSON.stringify(data),
        graphRevision,
      },
    })

    return NextResponse.json(
      { scene: { ...scene, dataParsed: tryParseJson<unknown>(scene.data, null) } },
      { status: 201 },
    )
  } catch (error) {
    console.error("POST /api/scenes failed:", error)
    return NextResponse.json({ error: "Failed to create scene" }, { status: 500 })
  }
}
