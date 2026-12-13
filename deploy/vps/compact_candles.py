#!/usr/bin/env python3
"""Fold closed candle days into compressed blocks and drop copied timeframes.

The chart reads 1-minute, 1-hour, and daily candles and builds every other
timeframe from those. Collections such as ``btcusdt_5m`` and ``btcusdt_4h``
are a second copy of the same prices. This job:

- packs 1-minute days older than two days into ``{symbol}_1m_d``
- packs 1-hour months older than this month into ``{symbol}_1h_d``
- keeps three years of packed 1-minute history, then deletes older minutes
- keeps 1-hour and daily candles
- deletes the copied timeframe collections

Run daily. If the database is down, it exits without changing anything.
"""

from __future__ import annotations

import os
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

from pymongo import MongoClient
from pymongo.errors import PyMongoError

_HERE = Path(__file__).resolve().parent
if str(_HERE) not in sys.path:
    sys.path.insert(0, str(_HERE))

from candle_pack import pack_bars  # noqa: E402

MONGO_URI = os.environ.get("MONGO_URI", "mongodb://127.0.0.1:27017/")
DB_NAME = os.environ.get("MONGO_DB_HISTORICAL", "historical_data")
LOOSE_1M_DAYS = int(os.environ.get("CANDLE_LOOSE_1M_DAYS", "2"))
KEEP_1M_DAYS = int(os.environ.get("CANDLE_1M_KEEP_DAYS", "1100"))
# Copied series. The chart aggregates these from 1m / 1h / 1d on read.
DERIVED_SUFFIXES = (
    "_2m",
    "_3m",
    "_5m",
    "_10m",
    "_15m",
    "_30m",
    "_45m",
    "_2h",
    "_4h",
    "_6h",
    "_8h",
    "_12h",
    "_1w",
)


def _day_key(stamp: datetime) -> str:
    return stamp.astimezone(timezone.utc).strftime("%Y-%m-%d")


def _bars_from_docs(docs: list[dict]) -> list[list[float]]:
    rows: list[list[float]] = []
    for doc in docs:
        data = doc.get("data") or {}
        try:
            rows.append(
                [
                    float(data.get("time") or 0),
                    float(data["open"]),
                    float(data["high"]),
                    float(data["low"]),
                    float(data["close"]),
                    float(data.get("volume") or 0),
                ]
            )
        except (KeyError, TypeError, ValueError):
            continue
    return rows


def pack_loose_days(db, name: str, now: datetime, loose_days: int, apply_keep: bool) -> tuple[int, int]:
    """Pack one base collection. Returns (days packed, docs removed)."""
    loose = db[name]
    packed = db[name + "_d"]
    cutoff = _day_key(now - timedelta(days=loose_days))
    old_ids = loose.find({"_id": {"$lt": f"{cutoff} "}}, projection={"_id": 1, "data": 1})
    by_day: dict[str, list[dict]] = {}
    for doc in old_ids:
        ident = str(doc.get("_id") or "")
        if len(ident) < 10:
            continue
        by_day.setdefault(ident[:10], []).append(doc)
    days = 0
    removed = 0
    for day, docs in by_day.items():
        rows = _bars_from_docs(docs)
        if not rows:
            continue
        blob = pack_bars(rows)
        if not blob:
            continue
        packed.replace_one(
            {"_id": day},
            {"_id": day, "n": len(rows), "pack": blob},
            upsert=True,
        )
        end = datetime.strptime(day, "%Y-%m-%d").replace(tzinfo=timezone.utc) + timedelta(days=1)
        result = loose.delete_many({"_id": {"$gte": f"{day} ", "$lt": f"{_day_key(end)} "}})
        removed += result.deleted_count
        days += 1
    if apply_keep:
        keep_after = _day_key(now - timedelta(days=KEEP_1M_DAYS))
        packed.delete_many({"_id": {"$lt": keep_after}})
        loose.delete_many({"_id": {"$lt": f"{keep_after} "}})
    return days, removed


def drop_derived(db) -> list[str]:
    dropped: list[str] = []
    for name in db.list_collection_names():
        if name.endswith(DERIVED_SUFFIXES):
            db.drop_collection(name)
            dropped.append(name)
    return dropped


def main() -> int:
    client = MongoClient(MONGO_URI, serverSelectionTimeoutMS=1500)
    try:
        client.admin.command("ping")
    except PyMongoError as exc:
        print(f"candle database is down, nothing packed ({exc.__class__.__name__})")
        return 0
    db = client[DB_NAME]
    now = datetime.now(timezone.utc)
    packed_days = 0
    removed = 0
    for name in list(db.list_collection_names()):
        if name.endswith("_1m") and not name.endswith("_1m_d"):
            days, gone = pack_loose_days(db, name, now, LOOSE_1M_DAYS, True)
        elif name.endswith("_1h") and not name.endswith("_1h_d"):
            days, gone = pack_loose_days(db, name, now, 14, False)
        else:
            continue
        packed_days += days
        removed += gone
    dropped = drop_derived(db)
    print(f"packed_days={packed_days} loose_removed={removed} derived_dropped={len(dropped)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
