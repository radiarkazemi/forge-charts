package com.forge.charts.engine

import kotlin.math.max
import kotlin.math.min
import kotlin.math.sqrt

fun aggregateBars(bars: List<Bar>, stepSec: Long): List<Bar> {
    if (stepSec <= 1L || bars.isEmpty()) return bars
    val out = ArrayList<Bar>()
    var current: Bar? = null
    var bucket = Long.MIN_VALUE
    for (bar in bars) {
        val start = Math.floorDiv(bar.time, stepSec) * stepSec
        val existing = current
        if (existing == null || start != bucket) {
            if (existing != null) out += existing
            bucket = start
            current = bar.copy(time = start)
        } else {
            current = existing.copy(
                high = max(existing.high, bar.high),
                low = min(existing.low, bar.low),
                close = bar.close,
                volume = existing.volume + bar.volume,
            )
        }
    }
    current?.let { out += it }
    return out
}

fun heikinAshi(bars: List<Bar>): List<Bar> {
    if (bars.isEmpty()) return emptyList()
    val out = ArrayList<Bar>(bars.size)
    var prevOpen = (bars.first().open + bars.first().close) / 2.0
    var prevClose = (bars.first().open + bars.first().high + bars.first().low + bars.first().close) / 4.0
    bars.forEachIndexed { index, bar ->
        val close = (bar.open + bar.high + bar.low + bar.close) / 4.0
        val open = if (index == 0) (bar.open + bar.close) / 2.0 else (prevOpen + prevClose) / 2.0
        out += bar.copy(
            open = open,
            close = close,
            high = max(bar.high, max(open, close)),
            low = min(bar.low, min(open, close)),
        )
        prevOpen = open
        prevClose = close
    }
    return out
}

fun sma(values: List<Double>, period: Int): List<Double?> {
    val out = MutableList<Double?>(values.size) { null }
    if (period <= 0) return out
    var sum = 0.0
    for (i in values.indices) {
        sum += values[i]
        if (i >= period) sum -= values[i - period]
        if (i >= period - 1) out[i] = sum / period
    }
    return out
}

fun ema(values: List<Double>, period: Int): List<Double?> {
    val out = MutableList<Double?>(values.size) { null }
    if (period <= 0 || values.size < period) return out
    val k = 2.0 / (period + 1)
    var prev = values.take(period).average()
    out[period - 1] = prev
    for (i in period until values.size) {
        prev = values[i] * k + prev * (1 - k)
        out[i] = prev
    }
    return out
}

data class Bands(
    val mid: List<Double?>,
    val upper: List<Double?>,
    val lower: List<Double?>,
)

fun bollinger(values: List<Double>, period: Int, k: Double = 2.0): Bands {
    val mid = sma(values, period)
    val upper = MutableList<Double?>(values.size) { null }
    val lower = MutableList<Double?>(values.size) { null }
    if (period <= 0) return Bands(mid, upper, lower)
    for (i in values.indices) {
        val center = mid[i] ?: continue
        var variance = 0.0
        for (j in (i - period + 1)..i) {
            val delta = values[j] - center
            variance += delta * delta
        }
        val deviation = sqrt(variance / period)
        upper[i] = center + k * deviation
        lower[i] = center - k * deviation
    }
    return Bands(mid, upper, lower)
}
