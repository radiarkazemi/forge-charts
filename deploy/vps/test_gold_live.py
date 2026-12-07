"""A delayed gold print grows forward from the token's later minutes."""

from __future__ import annotations

import unittest

from gold_live import align_intraday_bars, delayed_price, extend_gold_delay


def bar(t, o, h, l, c):
    return {"time": t, "open": o, "high": h, "low": l, "close": c}


class GoldLiveTest(unittest.TestCase):
    def test_off_grid_print_joins_its_candle(self):
        rows = align_intraday_bars(
            [
                bar(900, 3819.6, 3821.8, 3819.6, 3820.4),
                bar(1006, 3820.4, 3820.4, 3820.4, 3817.1),
            ],
            300,
        )
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["time"], 900)
        self.assertEqual(rows[0]["open"], 3819.6)
        self.assertEqual(rows[0]["close"], 3817.1)
        self.assertEqual(rows[0]["high"], 3821.8)

    def test_missing_five_minutes_follow_the_token(self):
        # Last gold print is the 09:15 candle. The clock is in 09:25.
        gold = [bar(900, 3816.0, 3818.0, 3815.0, 3817.0)]
        paxg = [
            bar(900, 3764.0, 3766.0, 3763.0, 3765.0),
            bar(1200, 3765.2, 3768.0, 3765.0, 3767.0),
            bar(1500, 3767.0, 3769.0, 3766.5, 3768.4),
        ]
        rows = extend_gold_delay(gold, paxg, 300, 1560, lambda _ts: True)
        self.assertEqual([row["time"] for row in rows], [900, 1200, 1500])
        self.assertEqual(rows[0]["close"], 3817.0)
        self.assertEqual(rows[0]["low"], 3815.0)
        # basis = 3817 - 3765 = 52. 09:20 close = 3767 + 52.
        self.assertAlmostEqual(rows[1]["close"], 3819.0)
        self.assertAlmostEqual(rows[1]["open"], 3817.0)
        self.assertAlmostEqual(rows[2]["close"], 3820.4)

    def test_a_long_gap_stays_empty(self):
        gold = [bar(0, 3800, 3801, 3799, 3800)]
        paxg = [bar(0, 3750, 3751, 3749, 3750), bar(3600, 3752, 3753, 3751, 3752)]
        rows = extend_gold_delay(gold, paxg, 300, 4000, lambda _ts: True)
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["close"], 3800)

    def test_a_closed_session_is_not_filled(self):
        gold = [bar(900, 3816, 3818, 3815, 3817)]
        paxg = [bar(900, 3765, 3766, 3764, 3765), bar(1200, 3766, 3767, 3765, 3766)]
        rows = extend_gold_delay(gold, paxg, 300, 1560, lambda _ts: False)
        self.assertEqual(len(rows), 1)

    def test_price_follows_the_token_and_rejects_a_break(self):
        paxg = [bar(100, 3760, 3761, 3759, 3760), bar(400, 3763, 3764, 3762, 3763)]
        self.assertAlmostEqual(delayed_price(3810, 100, paxg, 500), 3813)
        jumped = [bar(100, 3760, 3761, 3759, 3760), bar(400, 3820, 3821, 3819, 3820)]
        self.assertEqual(delayed_price(3810, 100, jumped, 500), 3810)


if __name__ == "__main__":
    unittest.main()
