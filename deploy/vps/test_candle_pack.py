"""Packed days round-trip to the same candles, including a gap."""

from __future__ import annotations

import unittest

from candle_pack import pack_bars, unpack_bars


class PackTest(unittest.TestCase):
    def test_day_with_a_gap_survives_compression(self):
        bars = [
            [1_700_000_000, 2650.125, 2651.5, 2649.25, 2650.5, 12],
            [1_700_000_060, 2650.5, 2652.0, 2650.0, 2651.25, 8],
            # Session break: the next bar is not the following minute.
            [1_700_003_600, 2651.25, 2654.5, 2648.0, 2649.75, 40],
        ]
        restored = unpack_bars(pack_bars(bars))
        self.assertEqual(len(restored), 3)
        self.assertEqual([int(row[0]) for row in restored], [1_700_000_000, 1_700_000_060, 1_700_003_600])
        for original, back in zip(bars, restored):
            for got, want in zip(back[1:5], original[1:5]):
                self.assertAlmostEqual(got, want, places=5)
            self.assertEqual(int(back[5]), int(original[5]))

    def test_packed_day_is_smaller_than_loose_documents(self):
        start = 1_700_000_000
        bars = []
        price = 42000.5
        for i in range(1440):
            price += 0.25 if i % 2 == 0 else -0.1
            bars.append([start + i * 60, price, price + 1.2, price - 0.8, price + 0.3, 100 + i])
        blob = pack_bars(bars)
        # One loose document is a few hundred bytes. A day of them is ~400KB
        # before indexes. The packed day stays well under that.
        self.assertLess(len(blob), 80_000)
        self.assertEqual(len(unpack_bars(blob)), 1440)


if __name__ == "__main__":
    unittest.main()
