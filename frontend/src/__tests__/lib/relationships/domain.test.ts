import { describe, expect, it } from "vitest";
import { buildPaths } from "@/lib/relationships/paths";
import { pathsFromRows } from "@/lib/relationships/service";
import {
  relationshipCreateBodySchema,
  relationshipUpdateBodySchema,
} from "@/lib/relationships/validation";
import { tagBodySchema } from "@/lib/tags/validation";

describe("buildPaths / pathsFromRows", () => {
  const rows = [
    { id: 1, parentId: null, name: "ダミー商事" },
    { id: 2, parentId: 1, name: "営業部" },
    { id: 3, parentId: 2, name: "第一課" },
    { id: 4, parentId: null, name: "ダミー財団" },
  ];

  it("祖先を遡って / 区切りの full_path を作る", () => {
    const paths = buildPaths(rows);
    expect(paths.get(1)).toBe("ダミー商事");
    expect(paths.get(2)).toBe("ダミー商事/営業部");
    expect(paths.get(3)).toBe("ダミー商事/営業部/第一課");
    expect(paths.get(4)).toBe("ダミー財団");
  });

  it("同じ結果をサービス側のヘルパーでも返す", () => {
    expect([...pathsFromRows(rows).entries()]).toEqual([
      ...buildPaths(rows).entries(),
    ]);
  });

  it("循環していても無限ループしない", () => {
    const cyclic = [
      { id: 1, parentId: 2, name: "A" },
      { id: 2, parentId: 1, name: "B" },
    ];
    const paths = buildPaths(cyclic);
    expect(paths.get(1)).toBeTypeOf("string");
    expect(paths.get(2)).toBeTypeOf("string");
  });
});

describe("タグ・所属の入力スキーマ", () => {
  it("タグは name 必須（空文字はスキーマを通る＝サービス層で 422）", () => {
    expect(tagBodySchema.safeParse({}).success).toBe(false);
    expect(tagBodySchema.safeParse({ name: "" }).success).toBe(true);
    expect(tagBodySchema.safeParse({ name: 1 }).success).toBe(false);
  });

  it("所属の作成は name 必須・parent_id は null 可", () => {
    expect(
      relationshipCreateBodySchema.safeParse({ name: "営業部" }).success,
    ).toBe(true);
    expect(
      relationshipCreateBodySchema.safeParse({
        name: "営業部",
        parent_id: null,
      }).success,
    ).toBe(true);
    expect(
      relationshipCreateBodySchema.safeParse({ name: "営業部", parent_id: "1" })
        .success,
    ).toBe(false);
  });

  it("所属の更新は未指定を許す（parent_id: null は指定として通る）", () => {
    expect(relationshipUpdateBodySchema.safeParse({}).success).toBe(true);
    expect(
      relationshipUpdateBodySchema.safeParse({ parent_id: null }).success,
    ).toBe(true);
    expect(relationshipUpdateBodySchema.safeParse({ name: 1 }).success).toBe(
      false,
    );
  });
});
