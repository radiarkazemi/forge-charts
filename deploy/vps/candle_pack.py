"""Packed candle days.

A chart platform does not keep one database document per minute. It keeps the
base series (1-minute and 1-hour), stores older days as one compressed block,
and builds every other timeframe from those when the chart asks.

One loose minute document is a few hundred bytes plus an index entry. A full
day of those is on the order of half a megabyte per symbol. The same day,
delta-coded and zlib-compressed, is a few kilobytes, which is the same idea
as the columnar compression ClickHouse and Timescale use for OHLCV.
"""

from __future__ import annotations

import struct
import zlib

MAGIC = b"FC1"
# Eight decimal places covers FX, gold, and large index prices inside int64.
SCALE = 100_000_000
_REC = struct.Struct("<i4qQ")


def pack_bars(bars: list[list[float]]) -> bytes:
    """Compress sorted [time, open, high, low, close, volume] rows."""
    rows = sorted(bars, key=lambda row: int(row[0]))
    if not rows:
        return b""
    t0 = int(rows[0][0])
    prev = [0, 0, 0, 0]
    out = bytearray()
    out += struct.pack("<Iq", len(rows), t0)
    for row in rows:
        t = int(row[0])
        scaled = [int(round(float(row[i + 1]) * SCALE)) for i in range(4)]
        deltas = [scaled[i] - prev[i] for i in range(4)]
        prev = scaled
        volume = int(round(float(row[5] or 0)))
        if volume < 0:
            volume = 0
        out += _REC.pack(t - t0, *deltas, volume)
    return zlib.compress(MAGIC + bytes(out), 6)


def unpack_bars(blob: bytes) -> list[list[float]]:
    raw = zlib.decompress(bytes(blob))
    if not raw.startswith(MAGIC):
        raise ValueError("unknown candle pack")
    raw = raw[len(MAGIC) :]
    count, t0 = struct.unpack_from("<Iq", raw, 0)
    offset = struct.calcsize("<Iq")
    prev = [0, 0, 0, 0]
    bars: list[list[float]] = []
    for _ in range(count):
        delta_t, d_open, d_high, d_low, d_close, volume = _REC.unpack_from(raw, offset)
        offset += _REC.size
        prev = [prev[0] + d_open, prev[1] + d_high, prev[2] + d_low, prev[3] + d_close]
        bars.append(
            [
                float(t0 + delta_t),
                prev[0] / SCALE,
                prev[1] / SCALE,
                prev[2] / SCALE,
                prev[3] / SCALE,
                float(volume),
            ]
        )
    return bars
