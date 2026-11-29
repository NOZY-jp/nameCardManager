/**
 * JSON エクスポート（`GET /api/v1/export/json`）のサーバー側処理。
 *
 * 既存 FastAPI `backend/app/api/v1/endpoints/export.py` と同じキー構成・並び順にする。
 * - `relationships` は parent_id 昇順（NULL 先頭）→ id。
 * - `tags` / `namecards` は id 昇順。
 * - `company_name` / `department` / `position` は二重管理のまま出力する（正規化しない）。
 * - 既存は `relationships` / `tags` の created_at・updated_at に now() を入れる
 *   （テーブルに時刻列が無いため）。互換のため同じくリクエスト時刻を入れる。
 */
import { asc, eq, inArray, sql } from "drizzle-orm";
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
import { relationshipPaths } from "@/lib/relationships/paths";
import { isoNow } from "@/lib/time";

type ImageRow = typeof nameCardImages.$inferSelect;
type ContactRow = typeof contactMethods.$inferSelect;

type CardTagRow = { nameCardId: number; id: number; name: string };
type CardRelRow = {
  nameCardId: number;
  id: number;
  name: string;
  parentId: number | null;
};

function groupByCard<T extends { nameCardId: number }>(
  rows: T[],
): Map<number, T[]> {
  const map = new Map<number, T[]>();
  for (const row of rows) {
    const list = map.get(row.nameCardId) ?? [];
    list.push(row);
    map.set(row.nameCardId, list);
  }
  return map;
}

export async function exportJson(userId: number) {
  const db = getDb();
  const [relRows, tagRows, cardRows] = await Promise.all([
    db
      .select({
        id: relationships.id,
        parentId: relationships.parentId,
        name: relationships.name,
      })
      .from(relationships)
      .where(eq(relationships.userId, userId))
      .orderBy(
        sql`${relationships.parentId} ASC NULLS FIRST`,
        asc(relationships.id),
      ),
    db
      .select({ id: tags.id, name: tags.name })
      .from(tags)
      .where(eq(tags.userId, userId))
      .orderBy(asc(tags.id)),
    db
      .select()
      .from(nameCards)
      .where(eq(nameCards.userId, userId))
      .orderBy(asc(nameCards.id)),
  ]);

  const cardIds = cardRows.map((row) => row.id);
  const [images, contacts, cardTags, cardRels, paths] = await Promise.all([
    cardIds.length === 0
      ? Promise.resolve([] as ImageRow[])
      : db
          .select()
          .from(nameCardImages)
          .where(inArray(nameCardImages.nameCardId, cardIds))
          .orderBy(asc(nameCardImages.position), asc(nameCardImages.id)),
    cardIds.length === 0
      ? Promise.resolve([] as ContactRow[])
      : db
          .select()
          .from(contactMethods)
          .where(inArray(contactMethods.nameCardId, cardIds))
          .orderBy(asc(contactMethods.id)),
    cardIds.length === 0
      ? Promise.resolve([] as CardTagRow[])
      : db
          .select({
            nameCardId: nameCardTags.nameCardId,
            id: tags.id,
            name: tags.name,
          })
          .from(nameCardTags)
          .innerJoin(tags, eq(tags.id, nameCardTags.tagId))
          .where(inArray(nameCardTags.nameCardId, cardIds))
          .orderBy(asc(tags.id)),
    cardIds.length === 0
      ? Promise.resolve([] as CardRelRow[])
      : db
          .select({
            nameCardId: nameCardRelationships.nameCardId,
            id: relationships.id,
            name: relationships.name,
            parentId: relationships.parentId,
          })
          .from(nameCardRelationships)
          .innerJoin(
            relationships,
            eq(relationships.id, nameCardRelationships.relationshipId),
          )
          .where(inArray(nameCardRelationships.nameCardId, cardIds))
          .orderBy(asc(relationships.id)),
    relationshipPaths(userId),
  ]);

  const imagesByCard = groupByCard(images);
  const contactsByCard = groupByCard(contacts);
  const tagsByCard = groupByCard(cardTags);
  const relsByCard = groupByCard(cardRels);
  const now = isoNow();

  return {
    exported_at: now,
    version: "1.0",
    relationships: relRows.map((rel) => ({
      id: rel.id,
      name: rel.name,
      parent_id: rel.parentId,
      full_path: paths.get(rel.id) ?? rel.name,
      created_at: now,
      updated_at: now,
    })),
    tags: tagRows.map((tag) => ({
      id: tag.id,
      name: tag.name,
      created_at: now,
      updated_at: now,
    })),
    namecards: cardRows.map((card) => {
      const createdAt = isoNow(new Date(card.createdAt));
      const updatedAt = isoNow(new Date(card.updatedAt));
      const cardImageRows = imagesByCard.get(card.id) ?? [];
      const cardContactRows = contactsByCard.get(card.id) ?? [];
      const cardTagRows = tagsByCard.get(card.id) ?? [];
      const cardRelRows = relsByCard.get(card.id) ?? [];

      return {
        id: card.id,
        user_id: card.userId,
        first_name: card.firstName,
        last_name: card.lastName,
        first_name_kana: card.firstNameKana,
        last_name_kana: card.lastNameKana,
        company_name: card.companyName,
        department: card.department,
        position: card.position,
        images: cardImageRows.map((image) => ({
          id: image.id,
          image_path: image.imagePath,
          position: image.position,
          created_at: isoNow(new Date(image.createdAt)),
        })),
        met_notes: card.metNotes,
        memo: card.memo,
        contact_methods: cardContactRows.map((contact) => ({
          id: contact.id,
          type: contact.type,
          value: contact.value,
          is_primary: contact.isPrimary,
        })),
        relationships: cardRelRows.map((rel) => ({
          id: rel.id,
          name: rel.name,
          parent_id: rel.parentId,
          full_path: paths.get(rel.id) ?? rel.name,
          created_at: createdAt,
          updated_at: updatedAt,
        })),
        tags: cardTagRows.map((tag) => ({
          id: tag.id,
          name: tag.name,
          created_at: createdAt,
          updated_at: updatedAt,
        })),
        relationship_ids: cardRelRows.map((rel) => rel.id),
        tag_ids: cardTagRows.map((tag) => tag.id),
        created_at: createdAt,
        updated_at: updatedAt,
      };
    }),
  };
}

export type ExportPayload = Awaited<ReturnType<typeof exportJson>>;
