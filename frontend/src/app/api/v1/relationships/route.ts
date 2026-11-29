import { NextResponse } from "next/server";
import {
  readJsonBody,
  serviceError,
  validationResponse,
  zodIssues,
} from "@/lib/api/http";
import { getCurrentUser, unauthorized } from "@/lib/auth/guard";
import { createRelationship, listRoots } from "@/lib/relationships/service";
import { relationshipCreateBodySchema } from "@/lib/relationships/validation";

/** GET /api/v1/relationships（ルートノードのみ・配列） */
export async function GET(request: Request): Promise<NextResponse> {
  const user = await getCurrentUser(request);
  if (!user) return unauthorized();
  try {
    return NextResponse.json(await listRoots(user.id));
  } catch (error) {
    return serviceError(error);
  }
}

/** POST /api/v1/relationships（201） */
export async function POST(request: Request): Promise<NextResponse> {
  const user = await getCurrentUser(request);
  if (!user) return unauthorized();

  const parsedBody = await readJsonBody(request);
  if (!parsedBody.ok) return validationResponse(parsedBody.issues);
  const parsed = relationshipCreateBodySchema.safeParse(parsedBody.body);
  if (!parsed.success) return validationResponse(zodIssues(parsed.error));

  try {
    const created = await createRelationship(user.id, {
      name: parsed.data.name,
      parent_id: parsed.data.parent_id ?? null,
    });
    return NextResponse.json(created, { status: 201 });
  } catch (error) {
    return serviceError(error);
  }
}
