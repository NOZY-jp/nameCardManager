FROM postgres:16-alpine

# clang + llvm（パッケージ名はバージョン非固定）。
# 以前は clang19/llvm19 を固定していたが、postgres:16-alpine のベースが新しくなると
# そのバージョンがリポジトリから消えて `apk add` が失敗する（2026-11-29 に CI で発生）。
# pg_bigm のビルドには clang/llvm が必須ではない（LLVM JIT の bitcode 用）が、
# 本番のイメージと揃えるため入れておく。
RUN apk add --no-cache \
    build-base \
    postgresql-dev \
    git \
    gcc \
    make \
    clang \
    llvm

RUN git clone https://github.com/pgbigm/pg_bigm.git /tmp/pg_bigm \
    && cd /tmp/pg_bigm \
    && make USE_PGXS=1 \
    && make USE_PGXS=1 install \
    && rm -rf /tmp/pg_bigm

RUN apk del build-base git gcc make clang llvm
