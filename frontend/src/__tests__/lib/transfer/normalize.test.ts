import { describe, expect, it } from "vitest";
import {
  diffExports,
  normalizeExport,
  stableStringify,
} from "@/lib/transfer/normalize";
import fixture from "../../../../e2e/fixtures/fastapi-export.json";

type Json = Record<string, unknown>;

/** ID を振り直し時刻を変えた「別の DB で作り直したエクスポート」を作る。 */
function renumber(payload: Json, offset: number): Json {
  const clone = JSON.parse(JSON.stringify(payload)) as {
    exported_at: string;
    relationships: Array<Json>;
    tags: Array<Json>;
    namecards: Array<Json>;
  };
  clone.exported_at = "2026-12-01T00:00:00.000000+00:00";
  const relMap = new Map<number, number>();
  const tagMap = new Map<number, number>();

  clone.relationships.forEach((rel, index) => {
    const oldId = rel.id as number;
    const newId = oldId + offset;
    relMap.set(oldId, newId);
    rel.id = newId;
    rel.created_at = "2026-12-01T00:00:00.000000+00:00";
    rel.updated_at = "2026-12-01T00:00:00.000000+00:00";
    void index;
  });
  clone.relationships.forEach((rel) => {
    if (typeof rel.parent_id === "number") {
      rel.parent_id = relMap.get(rel.parent_id) ?? rel.parent_id;
    }
  });

  clone.tags.forEach((tag) => {
    const oldId = tag.id as number;
    const newId = oldId + offset;
    tagMap.set(oldId, newId);
    tag.id = newId;
  });

  clone.namecards.forEach((card) => {
    card.id = (card.id as number) + offset;
    card.created_at = "2026-12-01T00:00:00.000000+00:00";
    card.updated_at = "2026-12-01T00:00:00.000000+00:00";
    for (const image of card.images as Array<Json>) {
      image.id = (image.id as number) + offset;
    }
    for (const contact of card.contact_methods as Array<Json>) {
      contact.id = (contact.id as number) + offset;
    }
    for (const rel of card.relationships as Array<Json>) {
      rel.id = relMap.get(rel.id as number) ?? rel.id;
      if (typeof rel.parent_id === "number") {
        rel.parent_id = relMap.get(rel.parent_id) ?? rel.parent_id;
      }
    }
    for (const tag of card.tags as Array<Json>) {
      tag.id = tagMap.get(tag.id as number) ?? tag.id;
    }
    card.relationship_ids = (card.relationship_ids as number[]).map(
      (id) => relMap.get(id) ?? id,
    );
    card.tag_ids = (card.tag_ids as number[]).map((id) => tagMap.get(id) ?? id);
  });

  return clone as unknown as Json;
}

describe("往復互換の正規化", () => {
  it("FastAPI のエクスポートを正規化できる（ID・時刻を落とす）", () => {
    const normalized = normalizeExport(fixture);
    expect(normalized.relationships).toHaveLength(4);
    expect(normalized.tags.slice().sort((a, b) => a.localeCompare(b))).toEqual(
      ["得意先", "展示会"].sort((a, b) => a.localeCompare(b)),
    );
    expect(normalized.namecards).toHaveLength(2);
    expect(stableStringify(normalized)).not.toContain('"id"');
    expect(stableStringify(normalized)).not.toContain("created_at");
  });

  it("ID と時刻だけが違うエクスポートは差分ゼロ", () => {
    expect(diffExports(fixture, renumber(fixture as Json, 100))).toEqual([]);
  });

  it("値・関連が違えば差分として出る", () => {
    const broken = renumber(fixture as Json, 100) as {
      tags: Array<Json>;
      namecards: Array<Json>;
    };
    broken.tags[0].name = "別タグ";
    broken.namecards[0].memo = "書き換え";
    const diffs = diffExports(fixture, broken);
    expect(diffs.length).toBeGreaterThan(0);
    expect(diffs.map((diff) => diff.path)).toEqual(
      expect.arrayContaining([
        expect.stringContaining("tags"),
        expect.stringContaining("memo"),
      ]),
    );
  });

  it("配列の順序は比較に影響しない（正規化で並べ替える）", () => {
    const shuffled = JSON.parse(JSON.stringify(fixture)) as {
      relationships: Array<Json>;
      namecards: Array<Json>;
    };
    shuffled.relationships.reverse();
    shuffled.namecards.reverse();
    expect(diffExports(fixture, shuffled)).toEqual([]);
  });
});
