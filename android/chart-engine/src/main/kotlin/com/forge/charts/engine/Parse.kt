package com.forge.charts.engine

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull

class MarketParseException(message: String) : Exception(message)

private val json = Json { ignoreUnknownKeys = true; isLenient = true }

@Serializable
private data class YahooEnvelope(val chart: YahooChartNode? = null)

@Serializable
private data class YahooChartNode(
    val result: List<YahooResult>? = null,
    val error: YahooErrorBody? = null,
)

@Serializable
private data class YahooErrorBody(val description: String? = null)

@Serializable
private data class YahooResult(
    val meta: YahooMeta? = null,
    val timestamp: List<Long>? = null,
    val indicators: YahooIndicators? = null,
)

@Serializable
private data class YahooMeta(
    val regularMarketPrice: Double? = null,
    val chartPreviousClose: Double? = null,
    val previousClose: Double? = null,
    val fulldayPrice: Double? = null,
    val fulldayChange: Double? = null,
    val fulldayChangePercent: Double? = null,
    val regularMarketChangePercent: Double? = null,
    val currency: String? = null,
)

@Serializable
private data class YahooIndicators(val quote: List<YahooQuoteArrays>? = null)

@Serializable
private data class YahooQuoteArrays(
    val open: List<Double?>? = null,
    val high: List<Double?>? = null,
    val low: List<Double?>? = null,
    val close: List<Double?>? = null,
    val volume: List<Double?>? = null,
)

@Serializable
private data class SparkEntry(
    val symbol: String? = null,
    val close: List<Double?>? = null,
    val chartPreviousClose: Double? = null,
    val previousClose: Double? = null,
    val fulldayPrice: Double? = null,
    val fulldayChange: Double? = null,
    val fulldayChangePercent: Double? = null,
)

data class SparkQuote(
    val feedSymbol: String,
    val price: Double,
    val change: Double,
    val changePercent: Double,
    val spark: List<Double>,
)

object MarketJson {
    fun parseYahooChart(body: String, ticker: String): BarSeries {
        val envelope = try {
            json.decodeFromString(YahooEnvelope.serializer(), body)
        } catch (error: Exception) {
            throw MarketParseException(error.message ?: "Yahoo chart could not be read")
        }
        envelope.chart?.error?.description?.let { throw MarketParseException(it) }
        val result = envelope.chart?.result?.firstOrNull() ?: return BarSeries(emptyList(), null)
        val bars = barsFrom(result)
        return BarSeries(bars, quoteFrom(ticker, result.meta, bars))
    }

    fun parseYahooSpark(body: String): List<SparkQuote> {
        val root = try {
            json.parseToJsonElement(body)
        } catch (error: Exception) {
            throw MarketParseException(error.message ?: "Yahoo spark could not be read")
        }
        if (root !is JsonObject) return emptyList()
        val entries = when {
            root["spark"] is JsonObject -> (root["spark"] as JsonObject).map { it.key to it.value }
            else -> root.map { it.key to it.value }
        }
        return entries.mapNotNull { (key, value) ->
            if (value !is JsonObject) return@mapNotNull null
            val entry = try {
                json.decodeFromJsonElement(SparkEntry.serializer(), value)
            } catch (_: Exception) {
                return@mapNotNull null
            }
            val feed = entry.symbol ?: key
            val closes = entry.close.orEmpty().filterNotNull()
            val price = entry.fulldayPrice ?: closes.lastOrNull() ?: return@mapNotNull null
            val previous = entry.chartPreviousClose ?: entry.previousClose ?: closes.dropLast(1).lastOrNull()
            val change = entry.fulldayChange ?: if (previous != null) price - previous else 0.0
            val percent = entry.fulldayChangePercent ?: if (previous != null && previous != 0.0) {
                (price - previous) / previous * 100.0
            } else {
                0.0
            }
            SparkQuote(feed, price, change, percent, closes)
        }
    }

    fun parseBinanceKlines(body: String): List<Bar> {
        val root = json.parseToJsonElement(body)
        if (root !is JsonArray) {
            val message = (root as? JsonObject)?.get("msg")?.jsonPrimitive?.contentOrNull
            throw MarketParseException(message ?: "Binance returned no klines")
        }
        return root.map { rowElement ->
            val row = rowElement.jsonArray
            Bar(
                time = (row[0].jsonPrimitive.longOrNull ?: 0L) / 1000L,
                open = row[1].jsonPrimitive.content.toDouble(),
                high = row[2].jsonPrimitive.content.toDouble(),
                low = row[3].jsonPrimitive.content.toDouble(),
                close = row[4].jsonPrimitive.content.toDouble(),
                volume = row[5].jsonPrimitive.content.toDouble(),
            )
        }
    }

    fun parseBinanceTickers(body: String): List<SparkQuote> {
        val root = json.parseToJsonElement(body)
        val rows = when (root) {
            is JsonArray -> root
            is JsonObject -> listOf(root)
            else -> emptyList()
        }
        return rows.mapNotNull { element ->
            val obj = element as? JsonObject ?: return@mapNotNull null
            val symbol = obj["symbol"]?.jsonPrimitive?.contentOrNull ?: return@mapNotNull null
            val price = obj["lastPrice"]?.jsonPrimitive?.doubleOrNull
                ?: obj["lastPrice"]?.jsonPrimitive?.contentOrNull?.toDoubleOrNull()
                ?: return@mapNotNull null
            val change = obj["priceChange"]?.jsonPrimitive?.contentOrNull?.toDoubleOrNull() ?: 0.0
            val percent = obj["priceChangePercent"]?.jsonPrimitive?.contentOrNull?.toDoubleOrNull() ?: 0.0
            SparkQuote(symbol, price, change, percent, emptyList())
        }
    }
}

private fun barsFrom(result: YahooResult): List<Bar> {
    val stamps = result.timestamp.orEmpty()
    val quote = result.indicators?.quote?.firstOrNull()
    if (quote == null) return emptyList()
    val bars = ArrayList<Bar>()
    for (i in stamps.indices) {
        val open = quote.open?.getOrNull(i)
        val close = quote.close?.getOrNull(i)
        if (open == null || close == null) continue
        val high = quote.high?.getOrNull(i) ?: maxOf(open, close)
        val low = quote.low?.getOrNull(i) ?: minOf(open, close)
        val volume = quote.volume?.getOrNull(i) ?: 0.0
        bars += Bar(stamps[i], open, high, low, close, volume)
    }
    return bars
}

private fun quoteFrom(ticker: String, meta: YahooMeta?, bars: List<Bar>): Quote? {
    val price = meta?.regularMarketPrice ?: meta?.fulldayPrice ?: bars.lastOrNull()?.close ?: return null
    val previous = meta?.chartPreviousClose ?: meta?.previousClose ?: bars.dropLast(1).lastOrNull()?.close
    val change = meta?.fulldayChange ?: if (previous != null) price - previous else 0.0
    val percent = meta?.fulldayChangePercent
        ?: meta?.regularMarketChangePercent
        ?: if (previous != null && previous != 0.0) change / previous * 100.0 else 0.0
    return Quote(ticker, price, change, percent)
}
