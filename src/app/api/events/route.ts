import { NextResponse } from "next/server"
import { z } from "zod"
import { guardApiMutation } from "@/lib/apiGuard"
import { db } from "@/lib/db"

export const dynamic = "force-dynamic"

const createEventSchema = z.object({
  level: z.enum(["info", "warn", "error"]).optional(),
  source: z.string().min(1).max(80).optional(),
  message: z.string().min(1).max(300),
})

export async function GET() {
  try {
    const events = await db.systemEvent.findMany({
      orderBy: { createdAt: "desc" },
      take: 50,
    })
    return NextResponse.json({ events })
  } catch (error) {
    console.error("GET /api/events failed:", error)
    return NextResponse.json({ error: "Failed to load events" }, { status: 500 })
  }
}

export async function POST(req: Request) {
  const blocked = guardApiMutation(req)
  if (blocked) return blocked
  try {
    const body: unknown = await req.json().catch(() => null)
    const parsed = createEventSchema.safeParse(body)
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid event payload", issues: parsed.error.issues },
        { status: 400 },
      )
    }

    const { level, source, message } = parsed.data
    const event = await db.systemEvent.create({
      data: {
        level: level ?? "info",
        source: source ?? "engine",
        message,
      },
    })

    return NextResponse.json({ event }, { status: 201 })
  } catch (error) {
    console.error("POST /api/events failed:", error)
    return NextResponse.json({ error: "Failed to create event" }, { status: 500 })
  }
}
