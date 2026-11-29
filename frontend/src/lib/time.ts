/**
 * FastAPI（jsonable_encoder / datetime.isoformat）と同じ形式の現在時刻。
 *
 * - マイクロ秒 6 桁・UTC オフセット `+00:00`（例 `2026-11-29T13:15:38.076000+00:00`）。
 * - 既存 FastAPI のレスポンスと文字列で一致させるために使う。
 */
export function isoNow(date: Date = new Date()): string {
  const iso = date.toISOString();
  const [head, rest] = iso.split(".");
  const millis = rest.slice(0, -1).padEnd(3, "0");
  return `${head}.${millis}000+00:00`;
}

/** 相対パス用のフルパス（`A/B/C`）を組み立てる。 */
export function joinPath(parts: string[]): string {
  return parts.join("/");
}
