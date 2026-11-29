/** タグ API の入力検証（FastAPI の Pydantic スキーマに対応）。 */
import { z } from "zod";

/** `TagCreate` / `TagUpdate` はどちらも `name: str` のみ（空文字はサービス層で 422）。 */
export const tagBodySchema = z.object({
  name: z.string(),
});

export type TagBody = z.infer<typeof tagBodySchema>;
