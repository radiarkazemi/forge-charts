package com.forge.charts.engine

import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min

data class Pt(val x: Float, val y: Float)

data class Rect(val left: Float, val top: Float, val right: Float, val bottom: Float) {
    val width: Float get() = right - left
    val height: Float get() = bottom - top
}

enum class TextAlign { LEFT, CENTER, RIGHT }

sealed interface Mark {
    data class FillRect(val rect: Rect, val style: String) : Mark
    data class StrokeRect(val rect: Rect, val style: String, val width: Float) : Mark
    data class Line(
        val x1: Float,
        val y1: Float,
        val x2: Float,
        val y2: Float,
        val style: String,
        val width: Float,
        val dash: Boolean = false,
    ) : Mark
    data class Polyline(val points: List<Pt>, val style: String, val width: Float) : Mark
    data class Polygon(val points: List<Pt>, val style: String) : Mark
    data class Text(
        val x: Float,
        val y: Float,
        val text: String,
        val style: String,
        val size: Float,
        val bold: Boolean,
        val align: TextAlign,
    ) : Mark
    data class Tag(
        val x: Float,
        val y: Float,
        val text: String,
        val caption: String?,
        val style: String,
    ) : Mark
}

data class Overlay(val style: String, val values: List<Double?>)

data class ChartSpec(
    val bars: List<Bar>,
    val viewport: Viewport,
    val width: Float,
    val height: Float,
    val type: ChartType,
    val precision: Int,
    val interval: Interval,
    val overlays: List<Overlay> = emptyList(),
    val hLines: List<Double> = emptyList(),
    val trends: List<TrendLine> = emptyList(),
    val manualRange: Pair<Double, Double>? = null,
    val nowEpochSec: Long = 0L,
    val zone: ZoneId = ZoneId.of("UTC"),
    val crosshairIndex: Int? = null,
    val crosshairPrice: Double? = null,
    val showVolume: Boolean = false,
    val insetLeft: Float = ChartInsets.LEFT,
    val insetTop: Float = ChartInsets.TOP,
    val insetRight: Float = ChartInsets.AXIS,
    val insetBottom: Float = ChartInsets.TIME,
)

data class ChartFrame(
    val plot: Rect,
    val priceTop: Float,
    val priceBottom: Float,
    val min: Double,
    val max: Double,
)

data class ChartScene(val frame: ChartFrame, val marks: List<Mark>)

private data class IndexedBar(val index: Int, val bar: Bar, val x: Float)

private val hourFormat = DateTimeFormatter.ofPattern("HH:mm", Locale.US)
private val dayMonthFormat = DateTimeFormatter.ofPattern("d MMM", Locale.US)
private val crossFormat = DateTimeFormatter.ofPattern("d MMM HH:mm", Locale.US)

object ChartInsets {
    const val LEFT = 8f
    const val TOP = 10f
    const val AXIS = 104f
    const val TIME = 30f
}

fun displayBars(spec: ChartSpec): List<Bar> =
    if (spec.type == ChartType.HEIKIN) heikinAshi(spec.bars) else spec.bars

fun frameFor(spec: ChartSpec): ChartFrame {
    val plot = Rect(
        left = spec.insetLeft,
        top = spec.insetTop,
        right = (spec.width - spec.insetRight).coerceAtLeast(spec.insetLeft + 1f),
        bottom = (spec.height - spec.insetBottom).coerceAtLeast(spec.insetTop + 1f),
    )
    val series = displayBars(spec)
    val volumeBand = if (spec.showVolume && series.isNotEmpty()) plot.height * 0.18f else 0f
    val priceBottom = (plot.bottom - volumeBand).coerceAtLeast(plot.top + 1f)
    val visible = placed(series, spec.viewport, plot)
    val range = spec.manualRange ?: autoRange(visible, spec)
    return ChartFrame(plot, plot.top, priceBottom, range.first, range.second)
}

fun layoutChart(spec: ChartSpec): ChartScene {
    val frame = frameFor(spec)
    val marks = ArrayList<Mark>()
    val series = displayBars(spec)
    val plot = frame.plot
    val visible = placed(series, spec.viewport, plot)
    val target = ((frame.priceBottom - frame.priceTop) / 72f).toInt().coerceIn(4, 12)
    val ticks = priceTicks(frame.min, frame.max, target)
    val step = if (ticks.size >= 2) ticks[1] - ticks[0] else (frame.max - frame.min)
    val reservedYs = ArrayList<Float>()
    series.lastOrNull()?.let { last ->
        val lineY = y(last.close, frame)
        if (lineY in frame.priceTop..frame.priceBottom) reservedYs += lineY
    }
    for (price in spec.hLines) {
        val lineY = y(price, frame)
        if (lineY in frame.priceTop..frame.priceBottom) reservedYs += lineY
    }
    for (tick in ticks) {
        val tickY = y(tick, frame)
        marks += Mark.Line(plot.left, tickY, plot.right, tickY, "grid", 1f)
        if (reservedYs.any { abs(it - tickY) < 22f }) continue
        val bold = isMultiple(tick, step * 5.0)
        marks += Mark.Text(
            x = plot.right + 8f,
            y = tickY,
            text = formatPrice(tick, spec.precision),
            style = if (bold) "textBold" else "text",
            size = if (bold) 13f else 12f,
            bold = bold,
            align = TextAlign.LEFT,
        )
    }
    marks += timeMarks(visible, spec, plot)
    if (spec.showVolume) marks += volumeMarks(visible, spec, frame)
    marks += seriesMarks(visible, spec, frame)
    for (overlay in spec.overlays) {
        polyline(overlay.values, overlay.style, series, spec.viewport, plot, frame)?.let { marks += it }
    }
    for (trend in spec.trends) {
        val x1 = xForIndex(indexForTime(trend.t1, series), spec.viewport, plot)
        val x2 = xForIndex(indexForTime(trend.t2, series), spec.viewport, plot)
        marks += Mark.Line(x1, y(trend.p1, frame), x2, y(trend.p2, frame), "trend", 2f)
    }
    for (price in spec.hLines) {
        val lineY = y(price, frame)
        if (lineY < frame.priceTop - 4f || lineY > frame.priceBottom + 4f) continue
        marks += Mark.Line(plot.left, lineY, plot.right, lineY, "hline", 1.7f)
        marks += Mark.Tag(plot.right + 2f, lineY, formatPrice(price, spec.precision), null, "hline")
    }
    val last = series.lastOrNull()
    if (last != null) {
        val lineY = y(last.close, frame)
        if (lineY in frame.priceTop..frame.priceBottom) {
            val style = if (last.close >= last.open) "upBody" else "downBody"
            marks += Mark.Line(plot.left, lineY, plot.right, lineY, style, 1.2f, dash = true)
            val remaining = countdownSeconds(spec.bars.lastOrNull()?.time ?: last.time, spec.interval, spec.nowEpochSec)
            marks += Mark.Tag(
                plot.right + 2f,
                lineY,
                formatPrice(last.close, spec.precision),
                formatCountdown(remaining),
                style,
            )
        }
    }
    val cross = spec.crosshairIndex
    if (cross != null && cross in series.indices) {
        val x = xForIndex(cross.toFloat(), spec.viewport, plot)
        marks += Mark.Line(x, frame.priceTop, x, frame.priceBottom, "cross", 1f, dash = true)
        val price = spec.crosshairPrice
        if (price != null) {
            val lineY = y(price, frame)
            marks += Mark.Line(plot.left, lineY, plot.right, lineY, "cross", 1f, dash = true)
            marks += Mark.Tag(plot.right + 2f, lineY, formatPrice(price, spec.precision), null, "crossTag")
        }
        val whenLabel = Instant.ofEpochSecond(series[cross].time).atZone(spec.zone)
        val text = if (spec.interval.seconds >= 86_400) {
            whenLabel.format(dayMonthFormat)
        } else {
            whenLabel.format(crossFormat)
        }
        marks += Mark.Text(x, plot.bottom + 16f, text, "text", 11f, false, TextAlign.CENTER)
    }
    return ChartScene(frame, marks)
}

fun indexForTime(time: Long, bars: List<Bar>): Float {
    if (bars.isEmpty()) return 0f
    if (time <= bars.first().time) return 0f
    if (time >= bars.last().time) {
        val last = bars.last().time
        val prev = bars.getOrNull(bars.lastIndex - 1)?.time ?: last
        val step = (last - prev).coerceAtLeast(1L)
        return (bars.lastIndex) + (time - last).toFloat() / step
    }
    var lo = 0
    var hi = bars.lastIndex
    while (lo < hi) {
        val mid = (lo + hi) / 2
        if (bars[mid].time < time) lo = mid + 1 else hi = mid
    }
    val right = lo
    val left = (right - 1).coerceAtLeast(0)
    val span = (bars[right].time - bars[left].time).coerceAtLeast(1L)
    return left + (time - bars[left].time).toFloat() / span
}

private fun y(price: Double, frame: ChartFrame): Float =
    priceToY(price, frame.min, frame.max, frame.priceTop, frame.priceBottom)

private fun placed(series: List<Bar>, viewport: Viewport, plot: Rect): List<IndexedBar> {
    if (series.isEmpty() || plot.width <= 1f || viewport.count <= 0f) return emptyList()
    val first = floor(viewport.start).toInt()
    val last = ceil(viewport.start + viewport.count).toInt()
    val out = ArrayList<IndexedBar>()
    for (index in first..last) {
        if (index !in series.indices) continue
        out += IndexedBar(index, series[index], xForIndex(index.toFloat(), viewport, plot))
    }
    return out
}

private fun xForIndex(index: Float, viewport: Viewport, plot: Rect): Float =
    plot.left + ((index + 0.5f - viewport.start) / viewport.count) * plot.width

private fun autoRange(visible: List<IndexedBar>, spec: ChartSpec): Pair<Double, Double> {
    var low = Double.POSITIVE_INFINITY
    var high = Double.NEGATIVE_INFINITY
    for (bar in visible) {
        low = min(low, bar.bar.low)
        high = max(high, bar.bar.high)
    }
    for (overlay in spec.overlays) {
        for (bar in visible) {
            val value = overlay.values.getOrNull(bar.index) ?: continue
            low = min(low, value)
            high = max(high, value)
        }
    }
    val barSpan = if (low.isFinite() && high.isFinite()) high - low else 0.0
    for (price in spec.hLines) {
        if (!low.isFinite() || absIn(price, low, high, barSpan)) {
            low = min(low, price)
            high = max(high, price)
        }
    }
    if (!low.isFinite() || !high.isFinite()) return 0.0 to 1.0
    val pad = if (high - low < 1e-9) max(abs(high) * 0.002, 0.01) else (high - low) * 0.08
    return (low - pad) to (high + pad)
}

private fun absIn(price: Double, low: Double, high: Double, span: Double): Boolean {
    val room = max(span, abs(high) * 0.01)
    return price in (low - room * 2)..(high + room * 2)
}

private fun timeMarks(visible: List<IndexedBar>, spec: ChartSpec, plot: Rect): List<Mark> {
    val marks = ArrayList<Mark>()
    var lastX = -10_000f
    var lastDay = -1
    for (bar in visible) {
        val zoned = Instant.ofEpochSecond(bar.bar.time).atZone(spec.zone)
        val day = zoned.dayOfYear
        val newDay = day != lastDay
        val intraday = spec.interval.seconds < 86_400
        val onGrid = intraday && zoned.minute == 0 && (zoned.hour % 6 == 0 || newDay)
        val wanted = newDay || onGrid || !intraday
        if (wanted && bar.x - lastX >= 68f && bar.x < plot.right - 4f) {
            val text = when {
                !intraday -> zoned.format(dayMonthFormat)
                newDay -> zoned.dayOfMonth.toString()
                else -> zoned.format(hourFormat)
            }
            marks += Mark.Text(bar.x, plot.bottom + 16f, text, "text", 12f, false, TextAlign.CENTER)
            lastX = bar.x
        }
        if (newDay) lastDay = day
    }
    return marks
}

private fun volumeMarks(visible: List<IndexedBar>, spec: ChartSpec, frame: ChartFrame): List<Mark> {
    val top = frame.priceBottom + 8f
    val bottom = frame.plot.bottom
    val maxVolume = visible.maxOfOrNull { it.bar.volume }?.takeIf { it > 0.0 } ?: return emptyList()
    val body = (frame.plot.width / spec.viewport.count * 0.68f).coerceAtLeast(1f)
    return visible.map { bar ->
        val height = ((bar.bar.volume / maxVolume) * (bottom - top)).toFloat()
        val up = bar.bar.close >= bar.bar.open
        Mark.FillRect(
            Rect(bar.x - body / 2f, bottom - height, bar.x + body / 2f, bottom),
            if (up) "volumeUp" else "volumeDown",
        )
    }
}

private fun seriesMarks(visible: List<IndexedBar>, spec: ChartSpec, frame: ChartFrame): List<Mark> {
    if (visible.isEmpty()) return emptyList()
    val body = (frame.plot.width / spec.viewport.count * 0.68f).coerceAtLeast(1f)
    return when (spec.type) {
        ChartType.LINE -> listOfNotNull(closeLine(visible, frame, "line"))
        ChartType.AREA -> buildList {
            closeLine(visible, frame, "line")?.let { add(it) }
            val points = visible.map { Pt(it.x, y(it.bar.close, frame)) }
            if (points.size >= 2) {
                val polygon = points + Pt(points.last().x, frame.priceBottom) + Pt(points.first().x, frame.priceBottom)
                add(Mark.Polygon(polygon, "area"))
            }
        }
        ChartType.BARS -> visible.flatMap { bar -> ohlc(bar, frame, body) }
        else -> visible.flatMap { bar -> candle(bar, frame, body) }
    }
}

private fun closeLine(visible: List<IndexedBar>, frame: ChartFrame, style: String): Mark.Polyline? {
    if (visible.size < 2) return null
    return Mark.Polyline(visible.map { Pt(it.x, y(it.bar.close, frame)) }, style, 2f)
}

private fun candle(bar: IndexedBar, frame: ChartFrame, body: Float): List<Mark> {
    val openY = y(bar.bar.open, frame)
    val closeY = y(bar.bar.close, frame)
    val top = min(openY, closeY)
    val bottom = max(openY, closeY).coerceAtLeast(top + 1f)
    val up = bar.bar.close >= bar.bar.open
    val style = if (up) "upBody" else "downBody"
    return listOf(
        Mark.Line(bar.x, y(bar.bar.high, frame), bar.x, y(bar.bar.low, frame), style, 1.3f),
        Mark.FillRect(Rect(bar.x - body / 2f, top, bar.x + body / 2f, bottom), style),
    )
}

private fun ohlc(bar: IndexedBar, frame: ChartFrame, body: Float): List<Mark> {
    val openY = y(bar.bar.open, frame)
    val closeY = y(bar.bar.close, frame)
    val style = if (bar.bar.close >= bar.bar.open) "upStroke" else "downStroke"
    return listOf(
        Mark.Line(bar.x, y(bar.bar.high, frame), bar.x, y(bar.bar.low, frame), style, 1.5f),
        Mark.Line(bar.x - body / 2f, openY, bar.x, openY, style, 1.5f),
        Mark.Line(bar.x, closeY, bar.x + body / 2f, closeY, style, 1.5f),
    )
}

private fun polyline(
    values: List<Double?>,
    style: String,
    series: List<Bar>,
    viewport: Viewport,
    plot: Rect,
    frame: ChartFrame,
): Mark.Polyline? {
    val points = ArrayList<Pt>()
    for (index in series.indices) {
        val value = values.getOrNull(index) ?: continue
        val x = xForIndex(index.toFloat(), viewport, plot)
        if (x < plot.left - 2f || x > plot.right + 2f) continue
        points += Pt(x, y(value, frame))
    }
    if (points.size < 2) return null
    return Mark.Polyline(points, style, 1.6f)
}
