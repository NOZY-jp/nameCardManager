import { NextResponse } from "next/server";
import {
  queryIssue,
  readJsonBody,
  serviceError,
  validationResponse,
  zodIssues,
} from "@/lib/api/http";
import { getCurrentUser, unauthorized } from "@/lib/auth/guard";
import { deleteTag, getTag, updateTag } from "@/lib/tags/service";
import { tagBodySchema } from "@/lib/tags/validation";

type Params = { params: Promise<{ id: string }> };

function parseId(raw: string): number | null {
  return /^\d+$/.test(raw) ? Number(raw) : null;
}

function idIssues() {
  return queryIssue("id", "int_parsing", "Input should be a valid integer");
}

/** GET /api/v1/tags/{id} */
export async function GET(
  request: Request,
  { params }: Params,
): Promise<NextResponse> {
  const user = await getCurrentUser(request);
  if (!user) return unauthorized();
  const id = parseId((await params).id);
  if (id === null) return validationResponse(idIssues());
  try {
    return NextResponse.json(await getTag(user.id, id));
  } catch (error) {
    return serviceError(error);
  }
}

/** PATCH /api/v1/tags/{id} */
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
  const parsed = tagBodySchema.safeParse(parsedBody.body);
  if (!parsed.success) return validationResponse(zodIssues(parsed.error));

  try {
    return NextResponse.json(await updateTag(user.id, id, parsed.data.name));
  } catch (error) {
    return serviceError(error);
  }
}

/** DELETE /api/v1/tags/{id}（204） */
export async function DELETE(
  request: Request,
  { params }: Params,
): Promise<NextResponse> {
  const user = await getCurrentUser(request);
  if (!user) return unauthorized();
  const id = parseId((await params).id);
  if (id === null) return validationResponse(idIssues());
  try {
    await deleteTag(user.id, id);
    return new NextResponse(null, { status: 204 });
  } catch (error) {
    return serviceError(error);
  }
}
