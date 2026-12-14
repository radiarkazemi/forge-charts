import unittest

from tv_feed import history_page_done


class HistoryPageDoneTest(unittest.TestCase):
    def test_short_monthly_page_is_the_whole_book(self) -> None:
        # 354 candles came back from a 2,000 request. Another page will not add years.
        self.assertTrue(history_page_done(354, 354, 2_000, 2_000))

    def test_full_page_keeps_reading_when_more_was_asked(self) -> None:
        self.assertFalse(history_page_done(3_000, 3_000, 8_000, 3_000))

    def test_enough_bars_stops(self) -> None:
        self.assertTrue(history_page_done(500, 500, 500, 5_000))

    def test_empty_page_stops(self) -> None:
        self.assertTrue(history_page_done(0, 0, 2_000, 2_000))

    def test_full_page_newer_than_the_cutoff_keeps_reading(self) -> None:
        # The latest 15m page can sit entirely after `before`. Older candles
        # are on the next page. Stopping here returned an empty book.
        self.assertFalse(history_page_done(5_000, 0, 420, 5_000))


if __name__ == "__main__":
    unittest.main()
