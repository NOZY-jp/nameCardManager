/**
 * エクスポート JSON の正規化（往復互換の比較用）。
 *
 * 往復で変わる値を落として「データとして同じか」を比べられる形にする。
 *
 * 落とす（比較しない）値:
 * - `exported_at` / `created_at` / `updated_at`
 *   → 既存 FastAPI は relations/tags の時刻に毎回 now() を入れ、relationships テーブルに
 *     時刻列が無い。往復で同じ値にならないため比較対象外（docs に明記）。
 * - すべての `id` と `user_id`
 *   → インポートで採番し直されるため。参照は名前・full_path に置き換えて比べる。
 *
 * 残す（比較する）値:
 * - 名刺のスカラー項目、画像（image_path と position）、連絡先（type/value/is_primary）、
 *   紐づくタグ名、紐づく所属の full_path。
 * - 所属の `name` / `parent`（親の full_path）、タグの `name`。
 */
type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function num(value: unknown): number {
  return typeof value === "number" ? value : 0;
}

function objects(value: unknown): JsonObject[] {
  if (!Array.isArray(value)) return [];
  return value.filter(isObject);
}

/** キーを辞書順に並べた JSON 文字列（差分の比較用）。 */
export function stableStringify(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(",")}]`;
  }
  if (isObject(value)) {
    const keys = Object.keys(value).sort();
    return `{${keys
      .map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

export type NormalizedExport = {
  relationships: Array<{ name: string | null; path: string | null }>;
  tags: string[];
  namecards: Array<Record<string, unknown>>;
};

export function normalizeExport(payload: unknown): NormalizedExport {
  if (!isObject(payload)) {
    throw new Error("export payload is not an object");
  }

  const relPathById = new Map<number, string>();
  for (const rel of objects(payload.relationships)) {
    if (typeof rel.id === "number" && typeof rel.full_path === "string") {
      relPathById.set(rel.id, rel.full_path);
    }
  }
  const tagNameById = new Map<number, string>();
  for (const tag of objects(payload.tags)) {
    if (typeof tag.id === "number" && typeof tag.name === "string") {
      tagNameById.set(tag.id, tag.name);
    }
  }

  const relationships = objects(payload.relationships)
    .map((rel) => ({
      name: str(rel.name),
      path: str(rel.full_path),
    }))
    .sort((a, b) => (a.path ?? "").localeCompare(b.path ?? ""));

  const tags = objects(payload.tags)
    .map((tag) => str(tag.name) ?? "")
    .sort((a, b) => a.localeCompare(b));

  const namecards = objects(payload.namecards)
    .map((card) => {
      const images = objects(card.images)
        .map((image) => ({
          image_path: str(image.image_path),
          position: num(image.position),
        }))
        .sort(
          (a, b) =>
            a.position - b.position ||
            (a.image_path ?? "").localeCompare(b.image_path ?? ""),
        );
      const contacts = objects(card.contact_methods)
        .map((contact) => ({
          type: str(contact.type),
          value: str(contact.value),
          is_primary: contact.is_primary === true,
        }))
        .sort(
          (a, b) =>
            (a.type ?? "").localeCompare(b.type ?? "") ||
            (a.value ?? "").localeCompare(b.value ?? ""),
        );
      const cardTags = objects(card.tags)
        .map((tag) => str(tag.name) ?? "")
        .sort((a, b) => a.localeCompare(b));
      const cardRels = objects(card.relationships)
        .map((rel) => str(rel.full_path) ?? "")
        .sort((a, b) => a.localeCompare(b));

      // 参照 ID は名前・パスに置き換える（ID は採番し直されるため）。
      const tagIds = Array.isArray(card.tag_ids)
        ? card.tag_ids
            .map((id) => (typeof id === "number" ? tagNameById.get(id) : null))
            .filter((name): name is string => typeof name === "string")
            .sort((a, b) => a.localeCompare(b))
        : [];
      const relIds = Array.isArray(card.relationship_ids)
        ? card.relationship_ids
            .map((id) => (typeof id === "number" ? relPathById.get(id) : null))
            .filter((path): path is string => typeof path === "string")
            .sort((a, b) => a.localeCompare(b))
        : [];

      return {
        first_name: str(card.first_name),
        last_name: str(card.last_name),
        first_name_kana: str(card.first_name_kana),
        last_name_kana: str(card.last_name_kana),
        company_name: str(card.company_name),
        department: str(card.department),
        position: str(card.position),
        met_notes: str(card.met_notes),
        memo: str(card.memo),
        images,
        contact_methods: contacts,
        tags: cardTags,
        relationships: cardRels,
        tag_ids: tagIds,
        relationship_ids: relIds,
      };
    })
    .sort((a, b) => stableStringify(a).localeCompare(stableStringify(b)));

  return { relationships, tags, namecards };
}

/** 正規化した2つのエクスポートの差分（空配列なら一致）。 */
export function diffExports(
  left: unknown,
  right: unknown,
): Array<{ path: string; left: unknown; right: unknown }> {
  const a = normalizeExport(left);
  const b = normalizeExport(right);
  const diffs: Array<{ path: string; left: unknown; right: unknown }> = [];

  const walk = (path: string, x: unknown, y: unknown) => {
    if (Array.isArray(x) || Array.isArray(y)) {
      const xs = Array.isArray(x) ? x : [];
      const ys = Array.isArray(y) ? y : [];
      if (xs.length !== ys.length) {
        diffs.push({
          path: `${path}.length`,
          left: xs.length,
          right: ys.length,
        });
      }
      const max = Math.max(xs.length, ys.length);
      for (let i = 0; i < max; i += 1) {
        walk(`${path}[${i}]`, xs[i], ys[i]);
      }
      return;
    }
    if (isObject(x) || isObject(y)) {
      const xo = isObject(x) ? x : {};
      const yo = isObject(y) ? y : {};
      const keys = new Set([...Object.keys(xo), ...Object.keys(yo)]);
      for (const key of keys) walk(`${path}.${key}`, xo[key], yo[key]);
      return;
    }
    if (x !== y) diffs.push({ path, left: x, right: y });
  };

  walk("export", a, b);
  return diffs;
}
