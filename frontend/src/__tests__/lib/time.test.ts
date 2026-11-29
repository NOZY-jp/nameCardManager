import { describe, expect, it } from "vitest";
import { isoNow } from "@/lib/time";

describe("isoNow", () => {
  it("FastAPI の isoformat と同じ形式（マイクロ秒6桁・+00:00）", () => {
    expect(isoNow(new Date("2026-11-29T13:15:38.076Z"))).toBe(
      "2026-11-29T13:15:38.076000+00:00",
    );
  });

  it("ミリ秒が無くても 6 桁にそろう", () => {
    expect(isoNow(new Date("2026-01-02T03:04:05.000Z"))).toBe(
      "2026-01-02T03:04:05.000000+00:00",
    );
  });
});
