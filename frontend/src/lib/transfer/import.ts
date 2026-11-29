/**
 * JSON インポート（`POST /api/v1/import/json`）のサーバー側処理。
 *
 * 既存 FastAPI `backend/app/api/v1/endpoints/import_.py` と同じ意味論にする。
 * - リクエストボディは dict のみ（配列・空・壊れた JSON は 400 `Invalid JSON format`）。
 * - `relationships` / `tags` / `namecards` は、**ID が既に DB にあればスキップ**する
 *   （既存と同じくユーザーで絞らない。同じ DB に再インポートすると全件スキップされる）。
 * - `tags` は同名のタグがユーザー内に既にあればスキップする。
 * - 参照 ID（parent_id・relationship_ids・tag_ids）は、インポート中に採番された ID へ
 *   読み替える。読み替え先が見つからない関連は無視する（既存と同じ）。
 * - **1 リクエスト = 1 トランザクション**。途中で失敗したら全件ロールバックする
 *   （既存もコミットはリクエスト末尾の 1 回だけ）。不正な要素は既存の 500 ではなく
 *   400 と理由を返す（差分として docs に記載）。
 */
import { and, eq } from "drizzle-orm";
import {
  contactMethods,
  nameCardImages,
  nameCardRelationships,
  nameCards,
  nameCardTags,
  relationships,
  tags,
} from "@/db/schema";
import { getDb } from "@/lib/db/client";
import { ServiceError } from "@/lib/service-error";

export type ImportCounts = {
  relationships: number;
  tags: number;
  namecards: number;
};

export type ImportResult = {
  imported: ImportCounts;
  skipped: ImportCounts;
};

type JsonObject = Record<string, unknown>;

function asObject(value: unknown): JsonObject | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  return value as JsonObject;
}

function asArray(value: unknown, field: string): unknown[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    throw new ServiceError(
      400,
      `Invalid JSON format: ${field} must be an array`,
    );
  }
  return value;
}

function asId(value: unknown): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value === "number" && Number.isInteger(value)) return value;
  throw new ServiceError(400, "Invalid JSON format: id must be an integer");
}

function requireName(item: JsonObject, field: string, index: number): string {
  const name = item.name;
  if (typeof name !== "string") {
    throw new ServiceError(
      400,
      `Invalid JSON format: ${field}[${index}].name is required`,
    );
  }
  return name;
}

function optionalString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

export async function importJson(
  userId: number,
  payload: unknown,
): Promise<ImportResult> {
  const root = asObject(payload);
  if (!root) throw new ServiceError(400, "Invalid JSON format");

  const relItems = asArray(root.relationships, "relationships");
  const tagItems = asArray(root.tags, "tags");
  const cardItems = asArray(root.namecards, "namecards");

  const imported: ImportCounts = {
    relationships: 0,
    tags: 0,
    namecards: 0,
  };
  const skipped: ImportCounts = { relationships: 0, tags: 0, namecards: 0 };

  const db = getDb();
  await db.transaction(async (tx) => {
    const relIdMap = new Map<number, number>();
    const tagIdMap = new Map<number, number>();

    // --- Relationships（親が先に来る前提。既存の export も親が先） ---
    for (const [index, raw] of relItems.entries()) {
      const item = asObject(raw);
      if (!item) {
        throw new ServiceError(
          400,
          `Invalid JSON format: relationships[${index}]`,
        );
      }
      const name = requireName(item, "relationships", index);
      const origId = asId(item.id);
      const parentId = asId(item.parent_id);

      if (origId !== null) {
        const existing = await tx
          .select({ id: relationships.id })
          .from(relationships)
          .where(eq(relationships.id, origId))
          .limit(1);
        if (existing[0]) {
          relIdMap.set(origId, existing[0].id);
          skipped.relationships += 1;
          continue;
        }
      }

      const mappedParent =
        parentId !== null ? (relIdMap.get(parentId) ?? parentId) : null;
      const inserted = await tx
        .insert(relationships)
        .values({ userId, name, parentId: mappedParent })
        .returning({ id: relationships.id });
      if (origId !== null) relIdMap.set(origId, inserted[0].id);
      imported.relationships += 1;
    }

    // --- Tags（同名はスキップ → 既存 ID はスキップ） ---
    for (const [index, raw] of tagItems.entries()) {
      const item = asObject(raw);
      if (!item) {
        throw new ServiceError(400, `Invalid JSON format: tags[${index}]`);
      }
      const name = requireName(item, "tags", index);
      const origId = asId(item.id);

      const sameName = await tx
        .select({ id: tags.id })
        .from(tags)
        .where(and(eq(tags.userId, userId), eq(tags.name, name)))
        .limit(1);
      if (sameName[0]) {
        if (origId !== null) tagIdMap.set(origId, sameName[0].id);
        skipped.tags += 1;
        continue;
      }

      if (origId !== null) {
        const existing = await tx
          .select({ id: tags.id })
          .from(tags)
          .where(eq(tags.id, origId))
          .limit(1);
        if (existing[0]) {
          tagIdMap.set(origId, existing[0].id);
          skipped.tags += 1;
          continue;
        }
      }

      const inserted = await tx
        .insert(tags)
        .values({ userId, name })
        .returning({ id: tags.id });
      if (origId !== null) tagIdMap.set(origId, inserted[0].id);
      imported.tags += 1;
    }

    // --- NameCards ---
    for (const [index, raw] of cardItems.entries()) {
      const item = asObject(raw);
      if (!item) {
        throw new ServiceError(400, `Invalid JSON format: namecards[${index}]`);
      }
      const origId = asId(item.id);
      if (origId !== null) {
        const existing = await tx
          .select({ id: nameCards.id })
          .from(nameCards)
          .where(eq(nameCards.id, origId))
          .limit(1);
        if (existing[0]) {
          skipped.namecards += 1;
          continue;
        }
      }

      const inserted = await tx
        .insert(nameCards)
        .values({
          userId,
          firstName: optionalString(item.first_name) ?? "",
          lastName: optionalString(item.last_name) ?? "",
          firstNameKana: optionalString(item.first_name_kana),
          lastNameKana: optionalString(item.last_name_kana),
          companyName: optionalString(item.company_name),
          department: optionalString(item.department),
          position: optionalString(item.position),
          metNotes: optionalString(item.met_notes),
          memo: optionalString(item.memo),
        })
        .returning({ id: nameCards.id });
      const cardId = inserted[0].id;

      const imageItems = asArray(item.images, `namecards[${index}].images`);
      for (const [imageIndex, rawImage] of imageItems.entries()) {
        const image = asObject(rawImage);
        if (!image) {
          throw new ServiceError(
            400,
            `Invalid JSON format: namecards[${index}].images[${imageIndex}]`,
          );
        }
        await tx.insert(nameCardImages).values({
          nameCardId: cardId,
          imagePath: optionalString(image.image_path) ?? "",
          position:
            typeof image.position === "number" ? image.position : imageIndex,
        });
      }

      const contactItems = asArray(
        item.contact_methods,
        `namecards[${index}].contact_methods`,
      );
      for (const [contactIndex, rawContact] of contactItems.entries()) {
        const contact = asObject(rawContact);
        const type = contact?.type;
        const value = contact?.value;
        if (typeof type !== "string" || typeof value !== "string") {
          throw new ServiceError(
            400,
            `Invalid JSON format: namecards[${index}].contact_methods[${contactIndex}]`,
          );
        }
        await tx.insert(contactMethods).values({
          nameCardId: cardId,
          type,
          value,
          isPrimary: contact?.is_primary === true,
        });
      }

      const relationshipIds = asArray(
        item.relationship_ids,
        `namecards[${index}].relationship_ids`,
      );
      for (const rawId of relationshipIds) {
        const id = asId(rawId);
        if (id === null) continue;
        const mapped = relIdMap.get(id) ?? id;
        const found = await tx
          .select({ id: relationships.id })
          .from(relationships)
          .where(eq(relationships.id, mapped))
          .limit(1);
        if (!found[0]) continue;
        await tx
          .insert(nameCardRelationships)
          .values({ nameCardId: cardId, relationshipId: mapped })
          .onConflictDoNothing();
      }

      const tagIds = asArray(item.tag_ids, `namecards[${index}].tag_ids`);
      for (const rawId of tagIds) {
        const id = asId(rawId);
        if (id === null) continue;
        const mapped = tagIdMap.get(id) ?? id;
        const found = await tx
          .select({ id: tags.id })
          .from(tags)
          .where(eq(tags.id, mapped))
          .limit(1);
        if (!found[0]) continue;
        await tx
          .insert(nameCardTags)
          .values({ nameCardId: cardId, tagId: mapped })
          .onConflictDoNothing();
      }

      imported.namecards += 1;
    }
  });

  return { imported, skipped };
}
