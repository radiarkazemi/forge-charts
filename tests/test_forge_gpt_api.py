import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "deploy" / "vps"))

from forge_gpt_api import brief_for, history_query, normalize_interval, parse_book, rows_to_bars  # noqa: E402


class ForgeGptApiTest(unittest.TestCase):
    def test_books(self) -> None:
        self.assertEqual(parse_book("EURUSD")[0], "tv")
        self.assertEqual(parse_book("EURUSD")[2], "FOREXCOM:EURUSD")
        self.assertEqual(parse_book("FXPRO:XAUUSD")[2], "FXPRO:XAUUSD")
        self.assertEqual(parse_book("فولاد")[0], "tse")
        self.assertEqual(parse_book("TSE:فملی")[2], "فملی")
        self.assertEqual(parse_book("BTCUSDT")[2], "BINANCE:BTCUSDT")

    def test_history_matches_the_chart_store(self) -> None:
        self.assertEqual(history_query("5"), ("1m", 5))
        self.assertEqual(history_query("240"), ("1h", 4))
        self.assertEqual(history_query("1D"), ("1d", 1))

    def test_intervals(self) -> None:
        self.assertEqual(normalize_interval("5m"), "5")
        self.assertEqual(normalize_interval("4h"), "240")
        self.assertEqual(normalize_interval("1d"), "1D")
        self.assertEqual(normalize_interval("nope"), "5")

    def test_brief_uses_only_the_candles(self) -> None:
        bars = rows_to_bars(
            [
                [1_700_000_000, 10, 12, 9, 11, 1],
                [1_700_000_300, 11, 14, 10, 13, 2],
            ]
        )
        brief = brief_for(bars)
        self.assertEqual(brief["windowHigh"], 14)
        self.assertEqual(brief["windowLow"], 9)
        self.assertEqual(brief["upCloses"], 2)
        self.assertEqual(brief["last"]["close"], 13)
        self.assertIn("Not a trade instruction", brief["note"])


if __name__ == "__main__":
    unittest.main()
