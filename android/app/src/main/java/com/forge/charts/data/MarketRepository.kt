package com.forge.charts.data

import com.forge.charts.engine.BarSeries
import com.forge.charts.engine.Interval
import com.forge.charts.engine.MarketJson
import com.forge.charts.engine.Quote
import com.forge.charts.engine.Symbol
import com.forge.charts.engine.aggregateBars
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

class HttpException(val code: Int) : Exception("HTTP $code")

class MarketRepository(private val http: Http = Http()) {
    @Volatile
    var binanceBlocked: Boolean = false
        private set

    suspend fun loadBars(symbol: Symbol, interval: Interval): BarSeries = withContext(Dispatchers.IO) {
        if (symbol.binance != null && !binanceBlocked) {
            try {
                return@withContext fetchBinance(symbol, interval)
            } catch (error: HttpException) {
                if (error.code == 451 || error.code == 403) binanceBlocked = true
                else if (symbol.yahoo == null) throw friendly(error)
            } catch (error: Exception) {
                if (symbol.yahoo == null) throw error
            }
        }
        if (symbol.yahoo == null) throw IllegalStateException("No feed for ${symbol.ticker}")
        fetchYahoo(symbol, interval)
    }

    suspend fun loadQuotes(symbols: List<Symbol>): List<Quote> = withContext(Dispatchers.IO) {
        val byTicker = LinkedHashMap<String, Quote>()
        val yahoo = symbols.mapNotNull { it.yahoo }
        if (yahoo.isNotEmpty()) {
            val query = yahoo.joinToString(",") { encode(it) }
            val body = getRetry(
                "https://query1.finance.yahoo.com/v8/finance/spark?symbols=$query&range=5d&interval=1d",
            )
            val spark = MarketJson.parseYahooSpark(body).associateBy { it.feedSymbol }
            for (symbol in symbols) {
                val row = symbol.yahoo?.let { spark[it] } ?: continue
                byTicker[symbol.ticker] = Quote(symbol.ticker, row.price, row.change, row.changePercent, row.spark)
            }
        }
        val pairs = symbols.mapNotNull { symbol -> symbol.binance?.let { it to symbol.ticker } }
        if (pairs.isNotEmpty() && !binanceBlocked) {
            try {
                val raw = pairs.joinToString(prefix = "[", postfix = "]") { "\"${it.first}\"" }
                val body = http.get(
                    "https://api.binance.com/api/v3/ticker/24hr?symbols=${encode(raw)}",
                )
                val tickers = MarketJson.parseBinanceTickers(body).associateBy { it.feedSymbol }
                for ((pair, ticker) in pairs) {
                    val row = tickers[pair] ?: continue
                    val spark = byTicker[ticker]?.spark.orEmpty()
                    byTicker[ticker] = Quote(ticker, row.price, row.change, row.changePercent, spark)
                }
            } catch (error: HttpException) {
                if (error.code == 451 || error.code == 403) binanceBlocked = true
            }
        }
        byTicker.values.toList()
    }

    private fun fetchYahoo(symbol: Symbol, interval: Interval): BarSeries {
        val plan = yahooPlan(interval)
        val url = "https://query2.finance.yahoo.com/v8/finance/chart/${encode(symbol.yahoo!!)}" +
            "?interval=${plan.interval}&range=${plan.range}&includePrePost=false"
        val parsed = MarketJson.parseYahooChart(getRetry(url), symbol.ticker)
        val bars = if (plan.aggregate) aggregateBars(parsed.bars, interval.seconds) else parsed.bars
        return parsed.copy(bars = bars)
    }

    private fun fetchBinance(symbol: Symbol, interval: Interval): BarSeries {
        val url = "https://api.binance.com/api/v3/klines?symbol=${symbol.binance}&interval=${binanceInterval(interval)}&limit=500"
        return BarSeries(MarketJson.parseBinanceKlines(http.get(url)), null)
    }

    private fun getRetry(url: String): String {
        try {
            return http.get(url)
        } catch (error: HttpException) {
            if (error.code != 429) throw friendly(error)
        }
        Thread.sleep(800)
        return try {
            http.get(url)
        } catch (error: HttpException) {
            throw friendly(error)
        }
    }

    private fun friendly(error: HttpException): IllegalStateException {
        val message = when (error.code) {
            429 -> "The data feed is rate limiting. Try again in a moment."
            451 -> "This feed is blocked in the current region."
            else -> "Market data failed (${error.code})."
        }
        return IllegalStateException(message, error)
    }
}

private data class YahooPlan(val interval: String, val range: String, val aggregate: Boolean)

private fun yahooPlan(interval: Interval): YahooPlan = when (interval) {
    Interval.M1 -> YahooPlan("1m", "5d", false)
    Interval.M5 -> YahooPlan("5m", "1mo", false)
    Interval.M15 -> YahooPlan("15m", "1mo", false)
    Interval.M30 -> YahooPlan("30m", "1mo", false)
    Interval.H1 -> YahooPlan("60m", "1mo", false)
    Interval.H4 -> YahooPlan("60m", "3mo", true)
    Interval.D1 -> YahooPlan("1d", "5y", false)
    Interval.W1 -> YahooPlan("1wk", "10y", false)
    Interval.MN -> YahooPlan("1mo", "max", false)
}

private fun binanceInterval(interval: Interval): String = when (interval) {
    Interval.M1 -> "1m"
    Interval.M5 -> "5m"
    Interval.M15 -> "15m"
    Interval.M30 -> "30m"
    Interval.H1 -> "1h"
    Interval.H4 -> "4h"
    Interval.D1 -> "1d"
    Interval.W1 -> "1w"
    Interval.MN -> "1M"
}

private fun encode(value: String): String = URLEncoder.encode(value, Charsets.UTF_8.name())

class Http {
    fun get(url: String): String {
        val connection = (URL(url).openConnection() as HttpURLConnection).apply {
            requestMethod = "GET"
            setRequestProperty("User-Agent", USER_AGENT)
            setRequestProperty("Accept", "application/json")
            connectTimeout = 15_000
            readTimeout = 20_000
        }
        try {
            val code = connection.responseCode
            val stream = if (code in 200..299) connection.inputStream else connection.errorStream
            val body = stream?.bufferedReader()?.use { it.readText() }.orEmpty()
            if (code !in 200..299) throw HttpException(code)
            return body
        } finally {
            connection.disconnect()
        }
    }

    private companion object {
        const val USER_AGENT =
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36"
    }
}
