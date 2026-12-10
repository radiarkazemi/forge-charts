package com.forge.charts.engine

import kotlinx.serialization.Serializable

data class Bar(
    val time: Long,
    val open: Double,
    val high: Double,
    val low: Double,
    val close: Double,
    val volume: Double,
)

data class Quote(
    val ticker: String,
    val price: Double,
    val change: Double,
    val changePercent: Double,
    val spark: List<Double> = emptyList(),
)

data class BarSeries(
    val bars: List<Bar>,
    val quote: Quote?,
)

enum class SymbolType { FOREX, CRYPTO, COMMODITY, INDEX, STOCK }

enum class Interval(val label: String, val seconds: Long) {
    M1("1m", 60),
    M5("5m", 300),
    M15("15m", 900),
    M30("30m", 1_800),
    H1("1h", 3_600),
    H4("4h", 14_400),
    D1("D", 86_400),
    W1("W", 604_800),
    MN("M", 2_592_000),
}

enum class ChartType(val label: String) {
    CANDLES("Candles"),
    COLORED("Colored"),
    BARS("Bars"),
    LINE("Line"),
    AREA("Area"),
    HEIKIN("Heikin Ashi"),
}

data class Symbol(
    val ticker: String,
    val name: String,
    val type: SymbolType,
    val precision: Int,
    val currency: String,
    val yahoo: String?,
    val binance: String?,
)

@Serializable
data class PriceAlert(
    val id: String,
    val ticker: String,
    val price: Double,
    val above: Boolean,
    val active: Boolean = true,
    val createdAt: Long,
)

@Serializable
data class Idea(
    val id: String,
    val ticker: String,
    val bias: String,
    val note: String,
    val price: Double,
    val createdAt: Long,
)

@Serializable
data class TrendLine(
    val t1: Long,
    val p1: Double,
    val t2: Long,
    val p2: Double,
)

@Serializable
data class AppState(
    val ticker: String = "XAUUSD",
    val interval: String = Interval.H1.name,
    val chartType: String = ChartType.CANDLES.name,
    val dark: Boolean = false,
    val showVolume: Boolean = false,
    val showSma: Boolean = false,
    val showEma: Boolean = false,
    val showBollinger: Boolean = false,
    val watchlist: List<String> = Symbols.defaultWatchlist,
    val alerts: List<PriceAlert> = emptyList(),
    val ideas: List<Idea> = emptyList(),
    val hLines: Map<String, List<Double>> = emptyMap(),
    val trends: Map<String, List<TrendLine>> = emptyMap(),
)

fun AppState.selectedSymbol(): Symbol = Symbols.find(ticker) ?: Symbols.all.first()

fun AppState.selectedInterval(): Interval = Interval.entries.firstOrNull { it.name == interval } ?: Interval.H1

fun AppState.selectedChartType(): ChartType = ChartType.entries.firstOrNull { it.name == chartType } ?: ChartType.CANDLES
