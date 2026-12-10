package com.forge.charts.engine

import java.awt.BasicStroke
import java.awt.Color
import java.awt.Font
import java.awt.RenderingHints
import java.awt.image.BufferedImage
import java.io.File
import java.time.ZoneId
import java.time.ZonedDateTime
import javax.imageio.ImageIO
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class EngineTest {
    @Test
    fun aggregatesFourHourBuckets() {
        val bars = listOf(
            bar(0, 10.0, 12.0, 9.0, 11.0, 1.0),
            bar(3600, 11.0, 14.0, 10.0, 13.0, 2.0),
            bar(7200, 13.0, 13.5, 8.0, 9.0, 3.0),
            bar(14_400, 9.0, 10.0, 8.5, 9.5, 4.0),
        )
        val rolled = aggregateBars(bars, 14_400)
        assertEquals(2, rolled.size)
        assertEquals(0L, rolled[0].time)
        assertEquals(10.0, rolled[0].open)
        assertEquals(9.0, rolled[0].close)
        assertEquals(14.0, rolled[0].high)
        assertEquals(8.0, rolled[0].low)
        assertEquals(6.0, rolled[0].volume)
        assertEquals(14_400L, rolled[1].time)
    }

    @Test
    fun heikinAshiFirstBarUsesOhlcAverage() {
        val ha = heikinAshi(listOf(bar(0, 10.0, 12.0, 8.0, 11.0, 1.0)))
        assertEquals(10.5, ha.single().open)
        assertEquals(10.25, ha.single().close)
        assertEquals(12.0, ha.single().high)
        assertEquals(8.0, ha.single().low)
    }

    @Test
    fun goldScaleStepsByTwenty() {
        assertEquals(20.0, niceStep(220.0, 12))
        assertEquals("3,724.53", formatPrice(3724.53, 2))
        assertEquals("-107.92 (-2.82%)", formatChange(-107.92, -2.82, 2))
        assertEquals("52:37", formatCountdown(52 * 60 + 37))
        assertEquals(3500L, countdownSeconds(0, Interval.H1, 100))
    }

    @Test
    fun zoomKeepsTheFocalBarStill() {
        val viewport = Viewport(100f, 50f)
        val zoomed = viewport.zoom(2f, focalX = 250f, plotLeft = 0f, plotWidth = 500f, barCount = 500)
        val focal = zoomed.start + (250f / 500f) * zoomed.count
        assertEquals(125.0, focal.toDouble(), 0.01)
    }

    @Test
    fun panRightRevealsOlderBars() {
        val viewport = Viewport(100f, 50f).pan(dx = 50f, plotWidth = 500f, barCount = 500)
        assertEquals(95.0, viewport.start.toDouble(), 0.01)
    }

    @Test
    fun higherPriceSitsHigherOnTheCanvas() {
        val high = priceToY(110.0, 100.0, 120.0, top = 0f, bottom = 100f)
        val low = priceToY(100.0, 100.0, 120.0, top = 0f, bottom = 100f)
        assertTrue(high < low)
    }

    @Test
    fun yahooSkipsNullBarsAndReadsTheDailyChange() {
        val body = """
            {"chart":{"result":[{"meta":{"regularMarketPrice":3724.53,"chartPreviousClose":3832.45,
            "fulldayChange":-107.92,"fulldayChangePercent":-2.82},"timestamp":[100,200],
            "indicators":{"quote":[{"open":[3800.0,null],"high":[3810.0,3700.0],"low":[3790.0,3600.0],
            "close":[3805.0,null],"volume":[10,null]}]}}],"error":null}}
        """.trimIndent()
        val series = MarketJson.parseYahooChart(body, "XAUUSD")
        assertEquals(1, series.bars.size)
        assertEquals(3805.0, series.bars.single().close)
        assertEquals(-107.92, series.quote?.change)
        assertEquals(-2.82, series.quote?.changePercent)
    }

    @Test
    fun sparkMapBecomesQuotes() {
        val body = """
            {"GC=F":{"symbol":"GC=F","close":[3800.0,3724.5],"chartPreviousClose":3832.45,
            "fulldayPrice":3724.5,"fulldayChange":-107.95,"fulldayChangePercent":-2.82}}
        """.trimIndent()
        val quote = MarketJson.parseYahooSpark(body).single()
        assertEquals("GC=F", quote.feedSymbol)
        assertEquals(3724.5, quote.price)
        assertEquals(2, quote.spark.size)
    }

    @Test
    fun binanceKlineUsesOpenTimeInSeconds() {
        val bars = MarketJson.parseBinanceKlines(
            """[[1700000000000,"100","110","90","105","12"]]""",
        )
        assertEquals(1_700_000_000L, bars.single().time)
        assertEquals(105.0, bars.single().close)
        assertEquals(12.0, bars.single().volume)
    }

    @Test
    fun risingClosesReadAsBuyers() {
        val bars = List(25) { index ->
            val close = 100.0 + index
            bar(index * 3600L, close - 1, close + 1, close - 2, close, 1.0)
        }
        val brief = structureBrief(bars)
        assertEquals("Buyers in control", brief.title)
        assertEquals("Higher high and higher low", brief.swing)
    }

    @Test
    fun equitySessionUsesNewYorkHours() {
        val ny = ZoneId.of("America/New_York")
        val open = ZonedDateTime.of(2026, 12, 9, 15, 0, 0, 0, ny).toInstant()
        val closed = ZonedDateTime.of(2026, 12, 12, 12, 0, 0, 0, ny).toInstant()
        assertTrue(isSessionOpen(SymbolType.STOCK, open))
        assertTrue(!isSessionOpen(SymbolType.STOCK, closed))
        assertTrue(isSessionOpen(SymbolType.CRYPTO, closed))
    }

    @Test
    fun previewRendersADecliningGoldChart() {
        val bars = sampleDecline()
        val viewport = followingViewport(bars.size, 56f)
        val spec = ChartSpec(
            bars = bars,
            viewport = viewport,
            width = 480f,
            height = 860f,
            type = ChartType.CANDLES,
            precision = 2,
            interval = Interval.H1,
            hLines = listOf(bars.last().close - 18.0),
            nowEpochSec = bars.last().time + 23 * 60,
            zone = ZoneId.of("UTC"),
        )
        val scene = layoutChart(spec)
        assertTrue(scene.marks.any { it is Mark.Tag })
        val last = bars.last()
        val lastY = priceToY(last.close, scene.frame.min, scene.frame.max, scene.frame.priceTop, scene.frame.priceBottom)
        val olderY = priceToY(bars.first().close, scene.frame.min, scene.frame.max, scene.frame.priceTop, scene.frame.priceBottom)
        assertTrue(lastY > olderY, "the selloff should sit lower on the canvas than the start")
        val image = BufferedImage(spec.width.toInt(), spec.height.toInt(), BufferedImage.TYPE_INT_RGB)
        val graphics = image.createGraphics()
        graphics.setRenderingHint(RenderingHints.KEY_ANTIALIASING, RenderingHints.VALUE_ANTIALIAS_ON)
        graphics.color = Color.WHITE
        graphics.fillRect(0, 0, image.width, image.height)
        drawScene(graphics, scene)
        graphics.dispose()
        val out = File("build/chart-preview.png")
        out.parentFile.mkdirs()
        ImageIO.write(image, "png", out)
        assertTrue(out.length() > 5_000)
    }
}

private fun bar(time: Long, open: Double, high: Double, low: Double, close: Double, volume: Double) =
    Bar(time, open, high, low, close, volume)

private fun sampleDecline(): List<Bar> {
    var price = 3880.0
    val start = 1_796_000_000L
    return List(140) { index ->
        val drift = when {
            index < 30 -> 1.6
            index < 90 -> -4.8
            else -> 1.1
        }
        val wobble = ((index * 17) % 9) - 4.0
        val open = price
        val close = price + drift + wobble
        val high = maxOf(open, close) + 6
        val low = minOf(open, close) - 6
        price = close
        bar(start + index * 3600L, open, high, low, close, 800.0 + index)
    }
}

private fun drawScene(graphics: java.awt.Graphics2D, scene: ChartScene) {
    val colors = mapOf(
        "grid" to Color(0xF0, 0xF3, 0xFA),
        "wick" to Color(0x13, 0x17, 0x22),
        "upBody" to Color.WHITE,
        "downBody" to Color(0x13, 0x17, 0x22),
        "upStroke" to Color(0x13, 0x17, 0x22),
        "downStroke" to Color(0x13, 0x17, 0x22),
        "text" to Color(0x13, 0x17, 0x22),
        "textBold" to Color(0x13, 0x17, 0x22),
        "last" to Color(0x13, 0x17, 0x22),
        "hline" to Color(0x29, 0x62, 0xFF),
        "trend" to Color(0x29, 0x62, 0xFF),
        "tag" to Color(0x29, 0x62, 0xFF),
        "crossTag" to Color(0x13, 0x17, 0x22),
        "watermark" to Color(0x13, 0x17, 0x22, 0x22),
        "line" to Color(0x29, 0x62, 0xFF),
        "area" to Color(0x33, 0x08, 0x99, 0x81),
    )
    val plot = scene.frame.plot
    val clip = graphics.clip
    graphics.clipRect(plot.left.toInt(), plot.top.toInt(), plot.width.toInt(), plot.height.toInt())
    for (mark in scene.marks) {
        if (mark is Mark.Text || mark is Mark.Tag) continue
        paint(graphics, mark, colors)
    }
    graphics.clip = clip
    for (mark in scene.marks) {
        if (mark is Mark.Text || mark is Mark.Tag) paint(graphics, mark, colors)
    }
}

private fun paint(graphics: java.awt.Graphics2D, mark: Mark, colors: Map<String, Color>) {
    when (mark) {
        is Mark.FillRect -> {
            graphics.color = colors.getValue(mark.style)
            graphics.fillRect(mark.rect.left.toInt(), mark.rect.top.toInt(), mark.rect.width.toInt().coerceAtLeast(1), mark.rect.height.toInt().coerceAtLeast(1))
        }
        is Mark.StrokeRect -> {
            graphics.color = colors.getValue(mark.style)
            graphics.stroke = BasicStroke(mark.width)
            graphics.drawRect(mark.rect.left.toInt(), mark.rect.top.toInt(), mark.rect.width.toInt().coerceAtLeast(1), mark.rect.height.toInt().coerceAtLeast(1))
        }
        is Mark.Line -> {
            graphics.color = colors.getValue(mark.style)
            graphics.stroke = if (mark.dash) {
                BasicStroke(mark.width, BasicStroke.CAP_BUTT, BasicStroke.JOIN_MITER, 1f, floatArrayOf(6f, 5f), 0f)
            } else {
                BasicStroke(mark.width)
            }
            graphics.drawLine(mark.x1.toInt(), mark.y1.toInt(), mark.x2.toInt(), mark.y2.toInt())
        }
        is Mark.Polyline -> {
            graphics.color = colors.getValue(mark.style)
            graphics.stroke = BasicStroke(mark.width)
            for (index in 0 until mark.points.lastIndex) {
                val a = mark.points[index]
                val b = mark.points[index + 1]
                graphics.drawLine(a.x.toInt(), a.y.toInt(), b.x.toInt(), b.y.toInt())
            }
        }
        is Mark.Polygon -> {
            graphics.color = colors.getValue(mark.style)
            val xs = mark.points.map { it.x.toInt() }.toIntArray()
            val ys = mark.points.map { it.y.toInt() }.toIntArray()
            graphics.fillPolygon(xs, ys, xs.size)
        }
        is Mark.Text -> {
            graphics.color = colors.getValue(mark.style)
            graphics.font = Font("SansSerif", if (mark.bold) Font.BOLD else Font.PLAIN, mark.size.toInt())
            val width = graphics.fontMetrics.stringWidth(mark.text)
            val x = when (mark.align) {
                TextAlign.LEFT -> mark.x
                TextAlign.CENTER -> mark.x - width / 2f
                TextAlign.RIGHT -> mark.x - width
            }
            graphics.drawString(mark.text, x, mark.y + graphics.fontMetrics.ascent / 2f)
        }
        is Mark.Tag -> {
            graphics.font = Font("SansSerif", Font.BOLD, 12)
            val metrics = graphics.fontMetrics
            val width = metrics.stringWidth(mark.text) + 16
            val height = metrics.height + 4
            val top = (mark.y - height / 2f).toInt()
            graphics.color = colors.getValue(mark.style)
            graphics.fillRoundRect(mark.x.toInt(), top, width, height, 8, 8)
            graphics.color = Color.WHITE
            graphics.drawString(mark.text, mark.x + 8f, top + metrics.ascent + 2f)
            if (mark.caption != null) {
                graphics.font = Font("SansSerif", Font.PLAIN, 11)
                graphics.color = Color(0x78, 0x7B, 0x86)
                val captionWidth = graphics.fontMetrics.stringWidth(mark.caption)
                graphics.drawString(mark.caption, mark.x + (width - captionWidth) / 2f, top + height + graphics.fontMetrics.ascent + 1f)
            }
        }
    }
}
