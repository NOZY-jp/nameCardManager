import { NextResponse } from "next/server";
import {
  queryIssue,
  readJsonBody,
  serviceError,
  validationResponse,
  zodIssues,
} from "@/lib/api/http";
import { getCurrentUser, unauthorized } from "@/lib/auth/guard";
import {
  deleteRelationship,
  getRelationship,
  updateRelationship,
} from "@/lib/relationships/service";
import { relationshipUpdateBodySchema } from "@/lib/relationships/validation";

type Params = { params: Promise<{ id: string }> };

function parseId(raw: string): number | null {
  return /^\d+$/.test(raw) ? Number(raw) : null;
}

function idIssues() {
  return queryIssue("id", "int_parsing", "Input should be a valid integer");
}

/** GET /api/v1/relationships/{id} */
export async function GET(
  request: Request,
  { params }: Params,
): Promise<NextResponse> {
  const user = await getCurrentUser(request);
  if (!user) return unauthorized();
  const id = parseId((await params).id);
  if (id === null) return validationResponse(idIssues());
  try {
    return NextResponse.json(await getRelationship(user.id, id));
  } catch (error) {
    return serviceError(error);
  }
}

/** PATCH /api/v1/relationships/{id} */
export async function PATCH(
  request: Request,
  { params }: Params,
): Promise<NextResponse> {
  const user = await getCurrentUser(request);
  if (!user) return unauthorized();
  const id = parseId((await params).id);
  if (id === null) return validationResponse(idIssues());

  const parsedBody = await readJsonBody(request);
  if (!parsedBody.ok) return validationResponse(parsedBody.issues);
  const parsed = relationshipUpdateBodySchema.safeParse(parsedBody.body);
  if (!parsed.success) return validationResponse(zodIssues(parsed.error));

  // 既存 FastAPI は `model_fields_set` で「未指定」と「null」を区別する。
  const raw = parsedBody.body as Record<string, unknown>;
  const patch: { name?: string; parent_id?: number | null } = {};
  if ("name" in raw) patch.name = parsed.data.name;
  if ("parent_id" in raw) patch.parent_id = parsed.data.parent_id ?? null;

  try {
    return NextResponse.json(await updateRelationship(user.id, id, patch));
  } catch (error) {
    return serviceError(error);
  }
}

/** DELETE /api/v1/relationships/{id}（204） */
export async function DELETE(
  request: Request,
  { params }: Params,
): Promise<NextResponse> {
  const user = await getCurrentUser(request);
  if (!user) return unauthorized();
  const id = parseId((await params).id);
  if (id === null) return validationResponse(idIssues());
  try {
    await deleteRelationship(user.id, id);
    return new NextResponse(null, { status: 204 });
  } catch (error) {
    return serviceError(error);
  }
}
