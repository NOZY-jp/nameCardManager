"""E2E 用の「FastAPI が返す JSON エクスポート」フィクスチャを生成する。

既存 FastAPI の export 実装（`app/api/v1/endpoints/export.py`）をそのまま呼び、
HTTP レスポンスと同じ形（`jsonable_encoder`）で JSON を書き出す。実データは使わず、
すべてダミー値。

使い方::

    cd backend && uv run python tools/make_export_fixture.py

出力: ``frontend/e2e/fixtures/fastapi-export.json``
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

from fastapi.encoders import jsonable_encoder
from sqlalchemy import create_engine
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

BACKEND_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND_DIR))

from app.api.v1.endpoints.export import export_json  # noqa: E402
from app.core.database import Base  # noqa: E402
from app.models import (  # noqa: E402
    ContactMethod,
    NameCard,
    NameCardImage,
    Relationship,
    Tag,
    User,
)
from app.schemas import CurrentUser  # noqa: E402

FIXTURE_PATH = (
    BACKEND_DIR.parent / "frontend" / "e2e" / "fixtures" / "fastapi-export.json"
)

DUMMY_EMAIL = "fixture-export@example.test"
# ID は他のテストデータと衝突しないよう大きめの値で採番する（比較では ID を落とす）。
ID_BASE = 61000


def _seed(session: Session) -> int:
    """ダミーデータを投入し、ユーザー ID を返す。"""
    user = User(email=DUMMY_EMAIL, password_hash="dummy-hash")
    session.add(user)
    session.flush()

    company = Relationship(
        id=ID_BASE + 1, user_id=user.id, name="ダミー商事", parent_id=None
    )
    session.add(company)
    session.flush()
    sales = Relationship(
        id=ID_BASE + 2, user_id=user.id, name="営業部", parent_id=company.id
    )
    session.add(sales)
    session.flush()
    team = Relationship(
        id=ID_BASE + 3, user_id=user.id, name="第一課", parent_id=sales.id
    )
    session.add(team)
    session.flush()
    foundation = Relationship(
        id=ID_BASE + 4, user_id=user.id, name="ダミー財団", parent_id=None
    )
    session.add(foundation)
    session.flush()

    exhibition = Tag(id=ID_BASE + 1, user_id=user.id, name="展示会")
    vip = Tag(id=ID_BASE + 2, user_id=user.id, name="得意先")
    session.add_all([exhibition, vip])
    session.flush()

    card1 = NameCard(
        id=ID_BASE + 1,
        user_id=user.id,
        first_name="太郎",
        last_name="サンプル",
        first_name_kana="タロウ",
        last_name_kana="サンプル",
        company_name="ダミー商事",
        department="営業部",
        position="課長",
        met_notes="ダミー展示会で名刺交換",
        memo="見積の相談あり",
    )
    session.add(card1)
    session.flush()
    session.add_all(
        [
            NameCardImage(
                id=ID_BASE + 1,
                name_card_id=card1.id,
                image_path="dummy/card1-front.webp",
                position=0,
            ),
            NameCardImage(
                id=ID_BASE + 2,
                name_card_id=card1.id,
                image_path="dummy/card1-back.webp",
                position=1,
            ),
            ContactMethod(
                name_card_id=card1.id,
                type="email",
                value="taro@example.test",
                is_primary=True,
            ),
            ContactMethod(
                name_card_id=card1.id,
                type="tel",
                value="03-0000-0001",
                is_primary=False,
            ),
        ]
    )
    card1.relationships.append(team)
    card1.tags.append(exhibition)

    card2 = NameCard(
        id=ID_BASE + 2,
        user_id=user.id,
        first_name="花子",
        last_name="テスト",
        first_name_kana=None,
        last_name_kana=None,
        company_name="ダミー財団",
        department=None,
        position=None,
        met_notes=None,
        memo="100%ダミーのメモ",
    )
    session.add(card2)
    session.flush()
    card2.relationships.append(foundation)
    card2.tags.append(vip)
    session.flush()
    return user.id


def build_payload() -> dict:
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(engine)
    session_factory = sessionmaker(bind=engine, autocommit=False, autoflush=False)
    session = session_factory()
    try:
        user_id = _seed(session)
        session.commit()
        payload = export_json(
            current_user=CurrentUser(id=user_id, email=DUMMY_EMAIL),
            db=session,
        )
        # HTTP レスポンスと同じ形（jsonable_encoder で datetime を ISO 文字列へ）
        return json.loads(json.dumps(jsonable_encoder(payload), ensure_ascii=False))
    finally:
        session.close()
        engine.dispose()


def main() -> None:
    payload = build_payload()
    FIXTURE_PATH.parent.mkdir(parents=True, exist_ok=True)
    FIXTURE_PATH.write_text(
        json.dumps(payload, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    counts = {key: len(payload[key]) for key in ("relationships", "tags", "namecards")}
    print(f"wrote {FIXTURE_PATH} ({counts})")


if __name__ == "__main__":
    main()
