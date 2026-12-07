"""Each chart reads its own TradingView broker book."""

from __future__ import annotations

import unittest

import tv_feed


class BrokerBookTest(unittest.TestCase):
    def setUp(self):
        tv_feed._INVALID.clear()

    def test_gold_channel_is_that_brokers_book(self):
        self.assertEqual(tv_feed.channel_book("forex:xauusd:FOREXCOM"), "FOREXCOM:XAUUSD")
        self.assertEqual(tv_feed.channel_book("forex:xauusd:FXPRO"), "FXPRO:XAUUSD")
        self.assertEqual(tv_feed.channel_book("forex:xauusd:OANDA"), "OANDA:XAUUSD")

    def test_a_rejected_venue_uses_the_fallback_book(self):
        self.assertEqual(tv_feed.book_candidates("FXCM:XAUUSD"), ["FXCM:XAUUSD", "FOREXCOM:XAUUSD"])
        tv_feed._INVALID["FXCM:XAUUSD"] = tv_feed.time.monotonic()
        self.assertEqual(tv_feed.channel_book("forex:xauusd:FXCM"), "FOREXCOM:XAUUSD")

    def test_crypto_and_bare_symbols(self):
        self.assertEqual(tv_feed.channel_book("crypto:btcusdt"), "BINANCE:BTCUSDT")
        self.assertEqual(tv_feed.bare_symbol_book("xauusd"), "FOREXCOM:XAUUSD")
        self.assertEqual(tv_feed.bare_symbol_book("btcusdt"), "BINANCE:BTCUSDT")
        self.assertIsNone(tv_feed.channel_book("iran:abshode"))

    def test_frames_round_trip(self):
        text = tv_feed.frame("a", [1]) + "~m~4~m~~h~1"
        self.assertEqual(tv_feed.split_frames(text), ['{"m":"a","p":[1]}', "~h~1"])

    def test_resolutions(self):
        self.assertEqual(tv_feed.tv_resolution("1d"), "1D")
        self.assertEqual(tv_feed.tv_resolution("240"), "240")


if __name__ == "__main__":
    unittest.main()
