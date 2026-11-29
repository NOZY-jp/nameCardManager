/** 所属（relationships）API の入力検証（FastAPI の Pydantic スキーマに対応）。 */
import { z } from "zod";

/** `RelationshipCreate`: `name` 必須・`parent_id` は任意（null 可）。 */
export const relationshipCreateBodySchema = z.object({
  name: z.string(),
  parent_id: z.number().int().nullable().optional(),
});

/** `RelationshipUpdate`: どちらも任意（未指定と null を区別する）。 */
export const relationshipUpdateBodySchema = z.object({
  name: z.string().optional(),
  parent_id: z.number().int().nullable().optional(),
});

export type RelationshipCreateBody = z.infer<
  typeof relationshipCreateBodySchema
>;
export type RelationshipUpdateBody = z.infer<
  typeof relationshipUpdateBodySchema
>;
