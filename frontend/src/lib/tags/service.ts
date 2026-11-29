/**
 * タグ CRUD のサーバー側処理（Drizzle + postgres.js）。
 *
 * 既存 FastAPI `backend/app/api/v1/endpoints/tags.py` と同じ挙動にする。
 * - 一覧は配列（ページネーションなし）。順序は既存の暗黙順に合わせて id 昇順にする。
 * - 空文字・空白のみの名前は 422（`detail` は **文字列**。Pydantic の検証エラーだけ配列）。
 * - 同じユーザー内の同名タグは 409 `Tag already exists`。
 * - 削除は中間テーブル（name_card_tags）だけ消し、名刺は消さない。
 */
import { and, eq } from "drizzle-orm";
import { nameCardTags, tags } from "@/db/schema";
import { getDb } from "@/lib/db/client";
import { ServiceError } from "@/lib/service-error";

export type TagResponse = { id: number; name: string };

function toResponse(row: { id: number; name: string }): TagResponse {
  return { id: row.id, name: row.name };
}

/** 空白のみは既存と同じ 422（detail は文字列）。 */
export function assertTagName(name: string): void {
  if (!name.trim()) {
    throw new ServiceError(422, "Tag name must not be empty");
  }
}

async function findDuplicate(
  userId: number,
  name: string,
  excludeId?: number,
): Promise<boolean> {
  const db = getDb();
  const rows = await db
    .select({ id: tags.id })
    .from(tags)
    .where(and(eq(tags.userId, userId), eq(tags.name, name)))
    .limit(1);
  const found = rows[0];
  if (!found) return false;
  return excludeId === undefined || found.id !== excludeId;
}

async function assertOwned(userId: number, id: number) {
  const db = getDb();
  const rows = await db
    .select({ id: tags.id, name: tags.name })
    .from(tags)
    .where(and(eq(tags.id, id), eq(tags.userId, userId)))
    .limit(1);
  const row = rows[0];
  if (!row) throw new ServiceError(404, "Tag not found");
  return row;
}

export async function listTags(userId: number): Promise<TagResponse[]> {
  const db = getDb();
  const rows = await db
    .select({ id: tags.id, name: tags.name })
    .from(tags)
    .where(eq(tags.userId, userId))
    .orderBy(tags.id);
  return rows.map(toResponse);
}

export async function createTag(
  userId: number,
  name: string,
): Promise<TagResponse> {
  assertTagName(name);
  if (await findDuplicate(userId, name)) {
    throw new ServiceError(409, "Tag already exists");
  }
  const db = getDb();
  const rows = await db
    .insert(tags)
    .values({ userId, name })
    .returning({ id: tags.id, name: tags.name });
  return toResponse(rows[0]);
}

export async function getTag(userId: number, id: number): Promise<TagResponse> {
  return toResponse(await assertOwned(userId, id));
}

export async function updateTag(
  userId: number,
  id: number,
  name: string,
): Promise<TagResponse> {
  await assertOwned(userId, id);
  assertTagName(name);
  if (await findDuplicate(userId, name, id)) {
    throw new ServiceError(409, "Tag already exists");
  }
  const db = getDb();
  const rows = await db
    .update(tags)
    .set({ name })
    .where(and(eq(tags.id, id), eq(tags.userId, userId)))
    .returning({ id: tags.id, name: tags.name });
  return toResponse(rows[0]);
}

/** 削除。中間テーブルの行だけ消し、名刺本体は残す（既存と同じ）。 */
export async function deleteTag(userId: number, id: number): Promise<void> {
  await assertOwned(userId, id);
  const db = getDb();
  await db.transaction(async (tx) => {
    await tx.delete(nameCardTags).where(eq(nameCardTags.tagId, id));
    await tx.delete(tags).where(and(eq(tags.id, id), eq(tags.userId, userId)));
  });
}
