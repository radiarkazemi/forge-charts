"""Owner directory summaries stay free of chart bodies and safety answers."""

import unittest

from profile_summary import summarize_profile


class SummarizeProfileTest(unittest.TestCase):
    def test_keeps_chart_names_and_drops_private_fields(self) -> None:
        summary = summarize_profile(
            {
                "version": 1,
                "keys": {
                    "forge.settings.v1": {"language": "fa", "lastSymbol": "FOREXCOM:XAUUSD", "theme": "dark"},
                    "forge.tv.charts": [
                        {
                            "name": "Gold",
                            "symbol": "FOREXCOM:XAUUSD",
                            "resolution": "60",
                            "timestamp": 10,
                            "content": "{\"secret\":true}",
                        }
                    ],
                    "forge.tv.drawingTemplates": {"LineToolTrendLine": {"a": "big"}},
                    "forge.auth.safetyProfile.v1": {"phone": "09120000000", "nationalId": "123"},
                },
            }
        )
        self.assertEqual(summary["language"], "fa")
        self.assertEqual(summary["lastSymbol"], "FOREXCOM:XAUUSD")
        self.assertEqual(summary["charts"], [{"name": "Gold", "symbol": "FOREXCOM:XAUUSD", "resolution": "60", "updatedAt": 10}])
        self.assertEqual(summary["drawingTools"], 1)
        packed = str(summary)
        self.assertNotIn("secret", packed)
        self.assertNotIn("0912", packed)
        self.assertNotIn("nationalId", packed)

    def test_empty_payload(self) -> None:
        self.assertEqual(summarize_profile(None)["charts"], [])
        self.assertEqual(summarize_profile({"keys": {}})["drawingTools"], 0)


if __name__ == "__main__":
    unittest.main()
