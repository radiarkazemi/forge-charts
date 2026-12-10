package com.forge.charts.engine

import java.time.Instant
import java.time.ZoneId
import java.util.Locale
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.exp
import kotlin.math.floor
import kotlin.math.log10
import kotlin.math.pow
import kotlin.math.round

fun formatPrice(value: Double, precision: Int): String {
    val digits = precision.coerceIn(0, 8)
    return String.format(Locale.US, "%,.${digits}f", value)
}

fun formatChange(change: Double, percent: Double, precision: Int): String {
    val changeText = signed(change, formatPrice(abs(change), precision))
    val percentText = signed(percent, String.format(Locale.US, "%.2f", abs(percent)))
    return "$changeText ($percentText%)"
}

private fun signed(value: Double, body: String): String = when {
    value > 0 -> "+$body"
    value < 0 -> "-$body"
    else -> body
}

fun formatCountdown(remainingSec: Long): String {
    val seconds = remainingSec.coerceAtLeast(0)
    val hours = seconds / 3600
    val minutes = (seconds % 3600) / 60
    val secs = seconds % 60
    return if (hours > 0) {
        "%d:%02d:%02d".format(Locale.US, hours, minutes, secs)
    } else {
        "%02d:%02d".format(Locale.US, minutes, secs)
    }
}

fun countdownSeconds(barTime: Long, interval: Interval, now: Long): Long {
    val step = interval.seconds
    if (step <= 0L) return 0L
    val closeAt = barTime + step
    if (now <= closeAt) return closeAt - now
    val next = (now / step + 1) * step
    return next - now
}

fun niceStep(span: Double, targetTicks: Int): Double {
    if (span <= 0.0 || targetTicks <= 0) return 1.0
    val rough = span / targetTicks
    val exponent = floor(log10(rough))
    val magnitude = 10.0.pow(exponent)
    val error = rough / magnitude
    val nice = when {
        error < 1.5 -> 1.0
        error < 3.0 -> 2.0
        error < 7.0 -> 5.0
        else -> 10.0
    }
    return nice * magnitude
}

fun priceTicks(min: Double, max: Double, targetTicks: Int): List<Double> {
    if (max <= min) return listOf(min)
    val step = niceStep(max - min, targetTicks)
    if (step <= 0.0) return emptyList()
    val out = ArrayList<Double>()
    var value = ceil(min / step) * step
    var guard = 0
    while (value <= max + step * 0.001 && guard < 40) {
        if (value >= min - step * 0.001) out += value
        value += step
        guard++
    }
    return out
}

fun isMultiple(value: Double, step: Double): Boolean {
    if (step <= 0.0) return false
    val quotient = value / step
    return abs(quotient - round(quotient)) < 1e-6
}

fun priceToY(price: Double, min: Double, max: Double, top: Float, bottom: Float): Float {
    val span = (max - min).takeIf { it > 0.0 } ?: 1.0
    val t = ((price - min) / span).toFloat()
    return bottom - t * (bottom - top)
}

fun yToPrice(y: Float, min: Double, max: Double, top: Float, bottom: Float): Double {
    val spanY = (bottom - top).takeIf { it != 0f } ?: 1f
    val t = ((bottom - y) / spanY).toDouble()
    return min + t * (max - min)
}

fun scaleRange(min: Double, max: Double, dy: Float, height: Float): Pair<Double, Double> {
    val factor = exp((dy / height.coerceAtLeast(1f)) * 1.2).toDouble()
    val mid = (min + max) / 2.0
    val half = ((max - min) / 2.0 * factor).coerceAtLeast(abs(mid) * 0.0005 + 1e-8)
    return (mid - half) to (mid + half)
}

fun isSessionOpen(type: SymbolType, now: Instant = Instant.now()): Boolean {
    if (type == SymbolType.CRYPTO) return true
    val ny = now.atZone(ZoneId.of("America/New_York"))
    val dow = ny.dayOfWeek.value
    val minutes = ny.hour * 60 + ny.minute
    if (type == SymbolType.STOCK || type == SymbolType.INDEX) {
        if (dow >= 6) return false
        return minutes in (9 * 60 + 30) until (16 * 60)
    }
    if (dow == 6) return false
    if (dow == 5 && minutes >= 17 * 60) return false
    if (dow == 7 && minutes < 17 * 60) return false
    return true
}
