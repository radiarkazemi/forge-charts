package com.forge.charts.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChange
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.drawText
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.sp
import com.forge.charts.engine.Bar
import com.forge.charts.engine.ChartSpec
import com.forge.charts.engine.ChartType
import com.forge.charts.engine.Interval
import com.forge.charts.engine.Mark
import com.forge.charts.engine.Overlay
import com.forge.charts.engine.TrendLine
import com.forge.charts.engine.Viewport
import com.forge.charts.engine.barIndexAt
import com.forge.charts.engine.followingViewport
import com.forge.charts.engine.frameFor
import com.forge.charts.engine.indexForTime
import com.forge.charts.engine.layoutChart
import com.forge.charts.engine.pan
import com.forge.charts.engine.priceToY
import com.forge.charts.engine.yToPrice
import com.forge.charts.engine.zoom
import java.time.ZoneId
import kotlin.math.hypot
import kotlinx.coroutines.withTimeoutOrNull

enum class DrawTool { PAN, HLINE, TREND, ERASE }

sealed interface EraseHit {
    data class Horizontal(val index: Int) : EraseHit
    data class Trend(val index: Int) : EraseHit
}

@Composable
fun CandleChart(
    bars: List<Bar>,
    interval: Interval,
    type: ChartType,
    precision: Int,
    dark: Boolean,
    showVolume: Boolean,
    overlays: List<Overlay>,
    hLines: List<Double>,
    erasableLines: List<Double>,
    trends: List<TrendLine>,
    tool: DrawTool,
    followToken: Int,
    onPlaceHLine: (Double) -> Unit,
    onPlaceTrend: (TrendLine) -> Unit,
    onErase: (EraseHit) -> Unit,
    onCrosshair: (Bar?) -> Unit,
    insetLeft: Dp = 44.dp,
    insetTop: Dp = 86.dp,
    insetRight: Dp = 72.dp,
    insetBottom: Dp = 56.dp,
    resetScale: Int = 0,
    onAutoScale: (Boolean) -> Unit = {},
    modifier: Modifier = Modifier,
) {
    val palette = chartPalette(dark, type)
    val measurer = rememberTextMeasurer()
    val zone = remember { ZoneId.systemDefault() }
    var viewport by remember(bars.isEmpty()) {
        mutableStateOf(followingViewport(bars.size.coerceAtLeast(1), 56f))
    }
    var follow by remember { mutableStateOf(true) }
    var manual by remember { mutableStateOf<Pair<Double, Double>?>(null) }
    var crossIndex by remember { mutableStateOf<Int?>(null) }
    var crossPrice by remember { mutableStateOf<Double?>(null) }
    var pending by remember { mutableStateOf<Pair<Long, Double>?>(null) }
    val barsState = rememberUpdatedState(bars)
    val toolState = rememberUpdatedState(tool)
    val linesState = rememberUpdatedState(erasableLines)
    val trendsState = rememberUpdatedState(trends)
    val hLinesState = rememberUpdatedState(hLines)
    val overlaysState = rememberUpdatedState(overlays)
    val typeState = rememberUpdatedState(type)
    val precisionState = rememberUpdatedState(precision)
    val intervalState = rememberUpdatedState(interval)
    val volumeState = rememberUpdatedState(showVolume)

    LaunchedEffect(bars.size, follow) {
        if (follow && bars.isNotEmpty()) viewport = followingViewport(bars.size, viewport.count)
    }
    LaunchedEffect(followToken) {
        if (followToken > 0 && bars.isNotEmpty()) {
            follow = true
            manual = null
            viewport = followingViewport(bars.size, viewport.count)
        }
    }
    LaunchedEffect(crossIndex, bars) {
        onCrosshair(crossIndex?.let { bars.getOrNull(it) })
    }
    LaunchedEffect(resetScale) {
        if (resetScale > 0) manual = null
    }
    LaunchedEffect(manual) {
        onAutoScale(manual == null)
    }

    Box(
        modifier.pointerInput(insetLeft, insetTop, insetRight, insetBottom) {
            val slop = viewConfiguration.touchSlop
            val longPress = viewConfiguration.longPressTimeoutMillis
            val doubleTap = viewConfiguration.doubleTapTimeoutMillis
            var lastTap = 0L
            awaitEachGesture {
                val down = awaitFirstDown(requireUnconsumed = false)
                val origin = down.position
                var last = origin
                var mode = Gesture.DOWN
                val started = System.currentTimeMillis()
                while (true) {
                    val remaining = longPress - (System.currentTimeMillis() - started)
                    val event = if (mode == Gesture.DOWN && remaining > 0) {
                        withTimeoutOrNull(remaining) { awaitPointerEvent() }
                    } else {
                        awaitPointerEvent()
                    }
                    val currentBars = barsState.value
                    val width = size.width.toFloat()
                    val height = size.height.toFloat()
                    val spec = specOf(
                        currentBars, viewport, width, height, typeState.value, precisionState.value, intervalState.value,
                        overlaysState.value, hLinesState.value, trendsState.value, manual, zone, null, null, volumeState.value,
                        insetLeft.toPx(), insetTop.toPx(), insetRight.toPx(), insetBottom.toPx(),
                    )
                    val frame = frameFor(spec)
                    if (event == null) {
                        mode = Gesture.CROSS
                        val index = barIndexAt(last.x, viewport, frame.plot.left, frame.plot.width, currentBars.size)
                        crossIndex = index
                        crossPrice = yToPrice(last.y, frame.min, frame.max, frame.priceTop, frame.priceBottom)
                        continue
                    }
                    val pressed = event.changes.filter { it.pressed }
                    if (pressed.isEmpty()) {
                        if (mode == Gesture.DOWN) {
                            val now = System.currentTimeMillis()
                            if (now - lastTap < doubleTap) {
                                lastTap = 0L
                                follow = true
                                manual = null
                                pending = null
                                if (currentBars.isNotEmpty()) viewport = followingViewport(currentBars.size, viewport.count)
                            } else {
                                lastTap = now
                                handleTap(
                                    x = last.x,
                                    y = last.y,
                                    bars = currentBars,
                                    frame = frame,
                                    viewport = viewport,
                                    tool = toolState.value,
                                    lines = linesState.value,
                                    trends = trendsState.value,
                                    pending = pending,
                                    onPending = { pending = it },
                                    onPlaceHLine = onPlaceHLine,
                                    onPlaceTrend = onPlaceTrend,
                                    onErase = onErase,
                                )
                            }
                        }
                        if (mode == Gesture.CROSS) {
                            crossIndex = null
                            crossPrice = null
                        }
                        break
                    }
                    if (pressed.size >= 2 && toolState.value == DrawTool.PAN) {
                        mode = Gesture.ZOOM
                        val a = pressed[0]
                        val b = pressed[1]
                        val dist = hypot((a.position.x - b.position.x).toDouble(), (a.position.y - b.position.y).toDouble()).toFloat().coerceAtLeast(1f)
                        val prev = hypot((a.previousPosition.x - b.previousPosition.x).toDouble(), (a.previousPosition.y - b.previousPosition.y).toDouble()).toFloat().coerceAtLeast(1f)
                        viewport = viewport.zoom(dist / prev, (a.position.x + b.position.x) / 2f, frame.plot.left, frame.plot.width, currentBars.size)
                        follow = false
                        event.changes.forEach { it.consume() }
                        continue
                    }
                    val change = pressed.first()
                    val pos = change.position
                    if (mode == Gesture.DOWN && hypot((pos.x - origin.x).toDouble(), (pos.y - origin.y).toDouble()) > slop) {
                        mode = if (toolState.value == DrawTool.PAN) Gesture.PAN else Gesture.DRAG
                    }
                    if (mode == Gesture.PAN) {
                        if (origin.x >= frame.plot.right) {
                            val range = manual ?: (frame.min to frame.max)
                            manual = com.forge.charts.engine.scaleRange(range.first, range.second, pos.y - last.y, frame.priceBottom - frame.priceTop)
                        } else {
                            viewport = viewport.pan(pos.x - last.x, frame.plot.width, currentBars.size)
                            follow = false
                        }
                        change.consume()
                    } else if (mode == Gesture.CROSS && currentBars.isNotEmpty()) {
                        crossIndex = barIndexAt(pos.x, viewport, frame.plot.left, frame.plot.width, currentBars.size)
                        crossPrice = yToPrice(pos.y, frame.min, frame.max, frame.priceTop, frame.priceBottom)
                        change.consume()
                    }
                    last = pos
                    if (change.positionChange() != Offset.Zero) change.consume()
                }
            }
        },
    ) {
        Canvas(Modifier.fillMaxSize()) {
            val spec = specOf(
                bars, viewport, size.width, size.height, type, precision, interval,
                overlays, hLines, trends, manual, zone, crossIndex, crossPrice, showVolume,
                insetLeft.toPx(), insetTop.toPx(), insetRight.toPx(), insetBottom.toPx(),
            )
            val scene = layoutChart(spec.copy(nowEpochSec = System.currentTimeMillis() / 1000))
            drawRect(palette.background)
            val plot = scene.frame.plot
            clipRect(plot.left, plot.top, plot.right, plot.bottom) {
                scene.marks.forEach { mark ->
                    if (mark !is Mark.Text && mark !is Mark.Tag) drawMark(mark, palette, measurer, density)
                }
            }
            scene.marks.forEach { mark ->
                if (mark is Mark.Text || mark is Mark.Tag) drawMark(mark, palette, measurer, density)
            }
            val anchor = pending
            if (anchor != null && bars.isNotEmpty()) {
                val frame = scene.frame
                val index = indexForTime(anchor.first, if (type == ChartType.HEIKIN) com.forge.charts.engine.heikinAshi(bars) else bars)
                val x = plot.left + ((index + 0.5f - viewport.start) / viewport.count) * plot.width
                val y = priceToY(anchor.second, frame.min, frame.max, frame.priceTop, frame.priceBottom)
                drawCircle(Blue, 5f, Offset(x, y))
            }
        }
    }
}

private enum class Gesture { DOWN, PAN, DRAG, ZOOM, CROSS }

private fun specOf(
    bars: List<Bar>,
    viewport: Viewport,
    width: Float,
    height: Float,
    type: ChartType,
    precision: Int,
    interval: Interval,
    overlays: List<Overlay>,
    hLines: List<Double>,
    trends: List<TrendLine>,
    manual: Pair<Double, Double>?,
    zone: ZoneId,
    crossIndex: Int?,
    crossPrice: Double?,
    showVolume: Boolean,
    insetLeft: Float,
    insetTop: Float,
    insetRight: Float,
    insetBottom: Float,
) = ChartSpec(
    bars = bars,
    viewport = viewport,
    width = width,
    height = height,
    type = type,
    precision = precision,
    interval = interval,
    overlays = overlays,
    hLines = hLines,
    trends = trends,
    manualRange = manual,
    zone = zone,
    crosshairIndex = crossIndex,
    crosshairPrice = crossPrice,
    showVolume = showVolume,
    insetLeft = insetLeft,
    insetTop = insetTop,
    insetRight = insetRight,
    insetBottom = insetBottom,
)

private fun handleTap(
    x: Float,
    y: Float,
    bars: List<Bar>,
    frame: com.forge.charts.engine.ChartFrame,
    viewport: Viewport,
    tool: DrawTool,
    lines: List<Double>,
    trends: List<TrendLine>,
    pending: Pair<Long, Double>?,
    onPending: (Pair<Long, Double>?) -> Unit,
    onPlaceHLine: (Double) -> Unit,
    onPlaceTrend: (TrendLine) -> Unit,
    onErase: (EraseHit) -> Unit,
) {
    if (bars.isEmpty()) return
    val price = yToPrice(y, frame.min, frame.max, frame.priceTop, frame.priceBottom)
    val index = barIndexAt(x, viewport, frame.plot.left, frame.plot.width, bars.size)
    val time = bars[index].time
    when (tool) {
        DrawTool.HLINE -> onPlaceHLine(price)
        DrawTool.TREND -> {
            val first = pending
            if (first == null) onPending(time to price)
            else {
                onPlaceTrend(TrendLine(first.first, first.second, time, price))
                onPending(null)
            }
        }
        DrawTool.ERASE -> nearest(x, y, bars, frame, viewport, lines, trends)?.let(onErase)
        DrawTool.PAN -> Unit
    }
}

private fun nearest(
    x: Float,
    y: Float,
    bars: List<Bar>,
    frame: com.forge.charts.engine.ChartFrame,
    viewport: Viewport,
    lines: List<Double>,
    trends: List<TrendLine>,
): EraseHit? {
    var best = 28f
    var hit: EraseHit? = null
    lines.forEachIndexed { index, price ->
        val lineY = priceToY(price, frame.min, frame.max, frame.priceTop, frame.priceBottom)
        val distance = kotlin.math.abs(lineY - y)
        if (distance < best) {
            best = distance
            hit = EraseHit.Horizontal(index)
        }
    }
    val series = bars
    trends.forEachIndexed { index, trend ->
        val x1 = frame.plot.left + ((indexForTime(trend.t1, series) + 0.5f - viewport.start) / viewport.count) * frame.plot.width
        val x2 = frame.plot.left + ((indexForTime(trend.t2, series) + 0.5f - viewport.start) / viewport.count) * frame.plot.width
        val y1 = priceToY(trend.p1, frame.min, frame.max, frame.priceTop, frame.priceBottom)
        val y2 = priceToY(trend.p2, frame.min, frame.max, frame.priceTop, frame.priceBottom)
        val distance = segmentDistance(x, y, x1, y1, x2, y2)
        if (distance < best) {
            best = distance
            hit = EraseHit.Trend(index)
        }
    }
    return hit
}

private fun segmentDistance(px: Float, py: Float, x1: Float, y1: Float, x2: Float, y2: Float): Float {
    val dx = x2 - x1
    val dy = y2 - y1
    val length = dx * dx + dy * dy
    val t = if (length == 0f) 0f else (((px - x1) * dx + (py - y1) * dy) / length).coerceIn(0f, 1f)
    val sx = x1 + t * dx
    val sy = y1 + t * dy
    return hypot((px - sx).toDouble(), (py - sy).toDouble()).toFloat()
}

private fun androidx.compose.ui.graphics.drawscope.DrawScope.drawMark(
    mark: Mark,
    palette: ChartPalette,
    measurer: androidx.compose.ui.text.TextMeasurer,
    density: Float,
) {
    fun color(style: String) = palette.colors[style] ?: palette.ink
    when (mark) {
        is Mark.FillRect -> drawRect(color(mark.style), Offset(mark.rect.left, mark.rect.top), Size(mark.rect.width, mark.rect.height))
        is Mark.StrokeRect -> drawRect(
            color(mark.style),
            Offset(mark.rect.left, mark.rect.top),
            Size(mark.rect.width, mark.rect.height),
            style = Stroke(mark.width),
        )
        is Mark.Line -> drawLine(
            color(mark.style),
            Offset(mark.x1, mark.y1),
            Offset(mark.x2, mark.y2),
            strokeWidth = mark.width,
            cap = StrokeCap.Round,
            pathEffect = if (mark.dash) PathEffect.dashPathEffect(floatArrayOf(7f, 5f)) else null,
        )
        is Mark.Polyline -> {
            if (mark.points.size < 2) return
            val path = Path().apply {
                moveTo(mark.points.first().x, mark.points.first().y)
                mark.points.drop(1).forEach { lineTo(it.x, it.y) }
            }
            drawPath(path, color(mark.style), style = Stroke(mark.width, cap = StrokeCap.Round, join = StrokeJoin.Round))
        }
        is Mark.Polygon -> {
            if (mark.points.size < 3) return
            val path = Path().apply {
                moveTo(mark.points.first().x, mark.points.first().y)
                mark.points.drop(1).forEach { lineTo(it.x, it.y) }
                close()
            }
            drawPath(path, color(mark.style))
        }
        is Mark.Text -> {
            val style = TextStyle(
                color = color(mark.style),
                fontSize = (mark.size / density).sp,
                fontWeight = if (mark.bold) FontWeight.Bold else FontWeight.Medium,
                fontFamily = FontFamily.SansSerif,
            )
            val layout = measurer.measure(mark.text, style)
            val x = when (mark.align) {
                com.forge.charts.engine.TextAlign.LEFT -> mark.x
                com.forge.charts.engine.TextAlign.CENTER -> mark.x - layout.size.width / 2f
                com.forge.charts.engine.TextAlign.RIGHT -> mark.x - layout.size.width
            }
            drawText(layout, topLeft = Offset(x, mark.y - layout.size.height / 2f))
        }
        is Mark.Tag -> {
            val style = TextStyle(color = androidx.compose.ui.graphics.Color.White, fontSize = (12f / density).sp, fontWeight = FontWeight.Bold, fontFamily = FontFamily.SansSerif)
            val layout = measurer.measure(mark.text, style)
            val caption = mark.caption
            val cap = caption?.let {
                measurer.measure(
                    it,
                    TextStyle(color = androidx.compose.ui.graphics.Color.White, fontSize = (10f / density).sp, fontWeight = FontWeight.Medium, fontFamily = FontFamily.SansSerif),
                )
            }
            val width = maxOf(layout.size.width, cap?.size?.width ?: 0) + 16f
            val height = layout.size.height + (cap?.size?.height ?: 0) + if (cap != null) 8f else 6f
            val top = mark.y - height / 2f
            drawRoundRect(color(mark.style), Offset(mark.x, top), Size(width, height), CornerRadius(3f, 3f))
            drawText(layout, topLeft = Offset(mark.x + 8f, top + 3f))
            if (cap != null) {
                drawText(cap, topLeft = Offset(mark.x + (width - cap.size.width) / 2f, top + layout.size.height + 2f))
            }
        }
    }
}
