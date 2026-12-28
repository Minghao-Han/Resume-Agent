import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { errorCodeResponse, errorResponse } from "@/lib/apiError";

type RouteParams = { params: Promise<{ id: string }> };

const updateSchema = z.object({
  name: z.string().min(1),
  typstSource: z.string(),
  isDefault: z.boolean().optional(),
});

export async function GET(_request: Request, { params }: RouteParams) {
  try {
    const { id } = await params;
    const template = await prisma.resumeTemplate.findUnique({ where: { id } });
    if (!template) return errorCodeResponse("NOT_FOUND", 404);
    return NextResponse.json(template);
  } catch (err) {
    return errorResponse(err);
  }
}

export async function PUT(request: Request, { params }: RouteParams) {
  try {
    const { id } = await params;
    const body = updateSchema.parse(await request.json());
    // Checked before anything is changed, so a missing template neither clears the default nor fails as a 500.
    const existing = await prisma.resumeTemplate.findUnique({ where: { id } });
    if (!existing) return errorCodeResponse("NOT_FOUND", 404);
    if (body.isDefault) {
      await prisma.resumeTemplate.updateMany({ data: { isDefault: false } });
    }
    const updated = await prisma.resumeTemplate.update({ where: { id }, data: body });
    return NextResponse.json(updated);
  } catch (err) {
    return errorResponse(err);
  }
}

export async function DELETE(_request: Request, { params }: RouteParams) {
  try {
    const { id } = await params;
    const existing = await prisma.resumeTemplate.findUnique({ where: { id } });
    if (!existing) return errorCodeResponse("NOT_FOUND", 404);
    await prisma.resumeTemplate.delete({ where: { id } });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return errorResponse(err);
  }
}
