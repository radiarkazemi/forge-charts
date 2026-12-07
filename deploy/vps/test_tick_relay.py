"""The stand-in gold tick keeps the candle level and follows the live change."""

from __future__ import annotations

import sys
import types
import unittest


def _load():
    aiohttp = types.ModuleType("aiohttp")
    aiohttp.ClientError = type("ClientError", (Exception,), {})
    aiohttp.ClientSession = object
    aiohttp.ClientTimeout = lambda **_kwargs: None
    web = types.ModuleType("aiohttp.web")
    web.WebSocketResponse = object
    web.Application = object
    web.Response = object
    web.json_response = lambda *_args, **_kwargs: None
    aiohttp.web = web
    sys.modules["aiohttp"] = aiohttp
    sys.modules["aiohttp.web"] = web
    import forge_tick_relay as relay

    return relay


relay = _load()


class SpotStepTest(unittest.TestCase):
    def test_starts_on_the_candle_book_not_the_token(self):
        spot, paxg = relay.step_spot(None, 3741.5, None, 3796.9)
        self.assertEqual(spot, 3796.9)
        self.assertEqual(paxg, 3741.5)

    def test_a_token_change_moves_the_candle(self):
        spot, paxg = relay.step_spot(3796.9, 3741.8, 3741.5, None)
        self.assertAlmostEqual(spot, 3797.2)
        self.assertEqual(paxg, 3741.8)

    def test_a_reconnect_jump_does_not_draw_a_wick(self):
        spot, paxg = relay.step_spot(3796.9, 3760.0, 3741.5, None)
        self.assertEqual(spot, 3796.9)
        self.assertEqual(paxg, 3760.0)

    def test_a_live_anchor_replaces_a_delayed_baseline(self):
        spot, paxg = relay.follow_gold(3810.0, 3760.0, 3762.0, 3818.4, True, True)
        self.assertEqual(spot, 3818.4)
        self.assertEqual(paxg, 3762.0)

    def test_the_same_anchor_keeps_following_the_token(self):
        spot, paxg = relay.follow_gold(3818.4, 3762.0, 3762.3, 3818.4, True, False)
        self.assertAlmostEqual(spot, 3818.7)
        self.assertEqual(paxg, 3762.3)

    def test_a_delayed_anchor_does_not_pull_the_price_back(self):
        spot, paxg = relay.follow_gold(3818.4, 3762.0, 3762.3, 3810.0, False, True)
        self.assertAlmostEqual(spot, 3818.7)
        self.assertEqual(paxg, 3762.3)

    def test_crypto_channel_maps_to_binance(self):
        self.assertEqual(relay.binance_symbol("crypto:btcusdt"), "BTCUSDT")
        self.assertIsNone(relay.binance_symbol("forex:xauusd:FOREXCOM"))


if __name__ == "__main__":
    unittest.main()
