package com.forge.charts.engine

import kotlin.math.roundToInt

data class Viewport(val start: Float, val count: Float)

fun Viewport.clamp(barCount: Int): Viewport {
    val count = count.coerceIn(10f, (barCount + 16).toFloat().coerceAtLeast(10f))
    val minStart = -8f
    val maxStart = (barCount + 4).toFloat()
    return Viewport(start.coerceIn(minStart, maxStart), count)
}

fun followingViewport(barCount: Int, count: Float, rightPad: Float = 8f): Viewport {
    val safeCount = count.coerceIn(10f, (barCount + 16).toFloat().coerceAtLeast(10f))
    return Viewport(barCount - safeCount + rightPad, safeCount).clamp(barCount.coerceAtLeast(1))
}

fun Viewport.pan(dx: Float, plotWidth: Float, barCount: Int): Viewport {
    val slot = plotWidth / count.coerceAtLeast(1f)
    return copy(start = start - dx / slot).clamp(barCount)
}

fun Viewport.zoom(
    factor: Float,
    focalX: Float,
    plotLeft: Float,
    plotWidth: Float,
    barCount: Int,
): Viewport {
    if (plotWidth <= 1f || factor <= 0f) return this
    val focalIndex = start + (focalX - plotLeft) / plotWidth * count
    val newCount = (count / factor).coerceIn(10f, (barCount + 16).toFloat().coerceAtLeast(10f))
    val newStart = focalIndex - (focalX - plotLeft) / plotWidth * newCount
    return Viewport(newStart, newCount).clamp(barCount)
}

fun barIndexAt(x: Float, viewport: Viewport, plotLeft: Float, plotWidth: Float, barCount: Int): Int {
    if (barCount <= 0 || plotWidth <= 1f) return 0
    val index = viewport.start + (x - plotLeft) / plotWidth * viewport.count
    return index.roundToInt().coerceIn(0, barCount - 1)
}
