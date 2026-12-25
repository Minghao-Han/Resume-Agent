import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { errorResponse } from "@/lib/apiError";

// The `calibration` column is left over from the retired template analysis; nothing reads it.
const OMIT_UNUSED = { calibration: true } as const;

export async function GET() {
  try {
    const templates = await prisma.resumeTemplate.findMany({ orderBy: { updatedAt: "desc" }, omit: OMIT_UNUSED });
    return NextResponse.json(templates);
  } catch (err) {
    return errorResponse(err);
  }
}

const createSchema = z.object({
  name: z.string().min(1),
  typstSource: z.string(),
  isDefault: z.boolean().optional(),
});

export async function POST(request: Request) {
  try {
    const body = createSchema.parse(await request.json());
    if (body.isDefault) {
      await prisma.resumeTemplate.updateMany({ data: { isDefault: false } });
    }
    const created = await prisma.resumeTemplate.create({ data: body, omit: OMIT_UNUSED });
    return NextResponse.json(created);
  } catch (err) {
    return errorResponse(err);
  }
}
