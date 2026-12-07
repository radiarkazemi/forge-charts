"""A close both neighbors reject is not a candle."""

from __future__ import annotations

import unittest

from candle_repair import repair_reverted_closes


def bar(t, o, h, l, c):
    return {"time": t, "open": o, "high": h, "low": l, "close": c}


class RepairTest(unittest.TestCase):
    def test_friday_settlement_print_is_removed(self):
        rows = repair_reverted_closes(
            [
                bar(1, 3820.0, 3821.3, 3819.2, 3820.1),
                bar(2, 3820.0, 3821.3, 3783.3, 3783.3),
                bar(3, 3820.8, 3833.5, 3819.5, 3832.8),
            ]
        )
        self.assertAlmostEqual(rows[1]["close"], 3820.0)
        self.assertAlmostEqual(rows[1]["low"], 3820.0)
        self.assertAlmostEqual(rows[1]["high"], 3821.3)

    def test_real_wick_stays(self):
        rows = repair_reverted_closes(
            [
                bar(1, 3820, 3821, 3819, 3820),
                bar(2, 3820, 3821, 3783, 3819),
                bar(3, 3819, 3822, 3818, 3821),
            ]
        )
        self.assertEqual(rows[1]["low"], 3783)
        self.assertEqual(rows[1]["close"], 3819)

    def test_continued_move_stays(self):
        rows = repair_reverted_closes(
            [
                bar(1, 3821, 3823, 3812, 3813),
                bar(2, 3813, 3814.3, 3781.7, 3790.5),
                bar(3, 3790.5, 3804, 3786, 3802),
            ]
        )
        self.assertAlmostEqual(rows[1]["low"], 3781.7)
        self.assertAlmostEqual(rows[1]["close"], 3790.5)


if __name__ == "__main__":
    unittest.main()
