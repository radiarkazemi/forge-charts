"""Session buckets match the TradingView 4H grid measured for each book."""

from __future__ import annotations

import unittest
from datetime import datetime, timezone

from broker_session import default_intraday_session, fx_week_open, gold_series_stale, ny_session_bucket, resolve_session


def utc(y, m, d, hh, mm=0) -> int:
    return int(datetime(y, m, d, hh, mm, tzinfo=timezone.utc).timestamp())


class SessionBucketTest(unittest.TestCase):
    def test_forexcom_gold_4h_is_18ny_not_utc(self):
        # 2026-12-02 07:30 UTC = 02:30 EST, inside the 02:00 EST candle.
        ts = utc(2026, 12, 2, 7, 30)
        self.assertEqual(ny_session_bucket(ts, 4 * 3600, 18), utc(2026, 12, 2, 7, 0))
        # UTC floor would be 04:00 UTC (23:00 EST) — the candle Forge used to draw.
        self.assertEqual((ts // (4 * 3600)) * (4 * 3600), utc(2026, 12, 2, 4, 0))

    def test_oanda_gold_4h_is_17ny(self):
        ts = utc(2026, 12, 2, 7, 30)  # 02:30 EST → 01:00 EST candle
        self.assertEqual(ny_session_bucket(ts, 4 * 3600, 17), utc(2026, 12, 2, 6, 0))

    def test_fx_majors_2h_follow_the_same_open(self):
        # 17:00 NY 2H grid is odd EST hours in winter. 03:10 EST = 08:10 UTC.
        ts = utc(2026, 12, 2, 8, 10)
        self.assertEqual(ny_session_bucket(ts, 2 * 3600, 17), utc(2026, 12, 2, 8, 0))

    def test_summer_dst(self):
        # 2026-07-02 19:30 EDT = 23:30 UTC, inside the 18:00 EDT candle (22:00 UTC).
        ts = utc(2026, 7, 2, 23, 30)
        self.assertEqual(ny_session_bucket(ts, 4 * 3600, 18), utc(2026, 7, 2, 22, 0))

    def test_defaults(self):
        self.assertEqual(default_intraday_session("xauusd"), 18)
        self.assertEqual(default_intraday_session("XAUUSD", "OANDA"), 17)
        self.assertEqual(default_intraday_session("eurusd", "PEPPERSTONE"), 17)
        self.assertIsNone(default_intraday_session("usoil"))
        self.assertIsNone(default_intraday_session("btcusdt"))
        self.assertEqual(resolve_session("utc", "xauusd"), None)
        self.assertEqual(resolve_session("17", "xauusd", "FOREXCOM"), 17)
        self.assertEqual(resolve_session("", "eurusd"), 17)

    def test_friday_close_is_current_until_sunday_open(self):
        friday = utc(2026, 12, 4, 21, 45)
        # Sunday 15:00 UTC is 10:00 New York, still before the 18:00 open.
        self.assertFalse(fx_week_open(utc(2026, 12, 6, 15, 0)))
        self.assertFalse(gold_series_stale(friday, utc(2026, 12, 6, 15, 0)))
        # Sunday 23:30 UTC is 18:30 New York. Friday's candle is a dead feed.
        self.assertTrue(fx_week_open(utc(2026, 12, 6, 23, 30)))
        self.assertTrue(gold_series_stale(friday, utc(2026, 12, 6, 23, 30)))
        # Monday morning, still open, Friday is still behind.
        self.assertTrue(gold_series_stale(friday, utc(2026, 12, 7, 7, 31)))
        # A candle from this hour is current.
        self.assertFalse(gold_series_stale(utc(2026, 12, 7, 7, 15), utc(2026, 12, 7, 7, 31)))


if __name__ == "__main__":
    unittest.main()
