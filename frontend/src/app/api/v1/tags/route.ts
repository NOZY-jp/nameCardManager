import { NextResponse } from "next/server";
import {
  readJsonBody,
  serviceError,
  validationResponse,
  zodIssues,
} from "@/lib/api/http";
import { getCurrentUser, unauthorized } from "@/lib/auth/guard";
import { createTag, listTags } from "@/lib/tags/service";
import { tagBodySchema } from "@/lib/tags/validation";

/** GET /api/v1/tags（配列・ページネーションなし） */
export async function GET(request: Request): Promise<NextResponse> {
  const user = await getCurrentUser(request);
  if (!user) return unauthorized();
  try {
    return NextResponse.json(await listTags(user.id));
  } catch (error) {
    return serviceError(error);
  }
}

/** POST /api/v1/tags（201） */
export async function POST(request: Request): Promise<NextResponse> {
  const user = await getCurrentUser(request);
  if (!user) return unauthorized();

  const parsedBody = await readJsonBody(request);
  if (!parsedBody.ok) return validationResponse(parsedBody.issues);
  const parsed = tagBodySchema.safeParse(parsedBody.body);
  if (!parsed.success) return validationResponse(zodIssues(parsed.error));

  try {
    return NextResponse.json(await createTag(user.id, parsed.data.name), {
      status: 201,
    });
  } catch (error) {
    return serviceError(error);
  }
}
