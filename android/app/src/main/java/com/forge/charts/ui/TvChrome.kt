package com.forge.charts.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.time.ZoneOffset
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter
import kotlinx.coroutines.delay

private val IconInk = Color(0xFF131722)
private val IconInkDark = Color(0xFFD1D4DC)

private enum class RailTool { CURSOR, TREND, HLINE, CHANNEL, FORK, BRUSH, TEXT, ICON, MEASURE, ZOOM, MAGNET, PENCIL, LOCK, EYE, TRASH }

/**
 * Left drawing rail, legend, Forge mark, and the date-range footer from the
 * mobile web chart (TradingView widget chrome).
 */
@Composable
fun DrawingRail(
    dark: Boolean,
    tool: DrawTool,
    onTool: (DrawTool) -> Unit,
    onCollapse: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val ink = if (dark) IconInkDark else IconInk
    val active = if (dark) Color(0xFF2A2E39) else Color(0xFFEEF0F5)
    Column(
        modifier.width(40.dp).fillMaxHeight().verticalScroll(rememberScrollState()).padding(vertical = 2.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        RailTool.entries.forEach { item ->
            val selected = when (item) {
                RailTool.CURSOR -> tool == DrawTool.PAN
                RailTool.TREND -> tool == DrawTool.TREND
                RailTool.HLINE -> tool == DrawTool.HLINE
                RailTool.TRASH -> tool == DrawTool.ERASE
                else -> false
            }
            Box(
                Modifier.padding(vertical = 1.dp).size(32.dp).clip(CircleShape)
                    .background(if (selected) active else Color.Transparent)
                    .clickable {
                        onTool(
                            when (item) {
                                RailTool.CURSOR -> DrawTool.PAN
                                RailTool.TREND -> DrawTool.TREND
                                RailTool.HLINE -> DrawTool.HLINE
                                RailTool.TRASH -> DrawTool.ERASE
                                else -> tool
                            },
                        )
                    },
                contentAlignment = Alignment.Center,
            ) {
                RailGlyph(item, ink, Modifier.size(18.dp))
            }
        }
        Box(
            Modifier.size(32.dp).clickable(onClick = onCollapse),
            contentAlignment = Alignment.Center,
        ) {
            Text("‹", color = ink, fontSize = 18.sp, fontWeight = FontWeight.Medium)
        }
    }
}

@Composable
fun ChartLegend(
    dark: Boolean,
    title: String,
    price: String?,
    change: String?,
    changeUp: Boolean?,
    session: String,
    open: Boolean,
    modifier: Modifier = Modifier,
) {
    val ink = if (dark) Color(0xFFD1D4DC) else Ink
    val muted = if (dark) Color(0xFF787B86) else Color(0xFF6A6D78)
    var expanded by remember { mutableStateOf(true) }
    Column(modifier) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                title,
                color = ink,
                fontWeight = FontWeight.SemiBold,
                fontSize = 13.sp,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f, fill = false),
            )
            Box(
                Modifier.padding(start = 8.dp).size(8.dp).clip(CircleShape)
                    .background(if (open) Color(0xFF089981) else muted),
            )
        }
        if (expanded && price != null) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(price, color = ink, fontWeight = FontWeight.Bold, fontSize = 15.sp)
                if (change != null) {
                    val color = when (changeUp) {
                        true -> if (dark) UpDark else Up
                        false -> if (dark) DownDark else Down
                        null -> muted
                    }
                    Text("  $change", color = color, fontWeight = FontWeight.SemiBold, fontSize = 15.sp, maxLines = 1)
                }
            }
            Text(session, color = muted, fontSize = 11.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(
                "⌃",
                color = muted,
                fontSize = 12.sp,
                modifier = Modifier.clickable { expanded = false }.padding(top = 2.dp),
            )
        } else if (!expanded) {
            Text("⌄", color = muted, fontSize = 12.sp, modifier = Modifier.clickable { expanded = true })
        }
    }
}

@Composable
fun ChartFooter(
    dark: Boolean,
    auto: Boolean,
    onWatchlist: () -> Unit,
    onAuto: () -> Unit,
    onSettings: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val ink = if (dark) Color(0xFFD1D4DC) else Ink
    val muted = if (dark) Color(0xFF787B86) else Color(0xFF6A6D78)
    val line = if (dark) Color(0xFF2A2E39) else Color(0xFFE0E3EB)
    var clock by remember { mutableStateOf(utcNow()) }
    LaunchedEffect(Unit) {
        while (true) {
            clock = utcNow()
            delay(1000)
        }
    }
    Row(
        modifier.fillMaxWidth().height(34.dp).background(if (dark) Ink else Color.White),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.width(40.dp).clickable(onClick = onWatchlist), contentAlignment = Alignment.Center) {
            FooterStar(ink)
        }
        Box(Modifier.width(1.dp).height(16.dp).background(line))
        Text(
            "Date range",
            color = ink,
            fontSize = 12.sp,
            fontWeight = FontWeight.Medium,
            modifier = Modifier.padding(start = 10.dp),
        )
        Text(" ▾", color = muted, fontSize = 11.sp)
        Text(
            clock,
            color = ink,
            fontSize = 12.sp,
            fontWeight = FontWeight.Medium,
            modifier = Modifier.weight(1f).padding(horizontal = 8.dp),
        )
        Box(Modifier.width(1.dp).height(16.dp).background(line))
        Text("log", color = muted, fontSize = 12.sp, modifier = Modifier.padding(horizontal = 8.dp))
        Text(
            "auto",
            color = if (auto) Blue else muted,
            fontSize = 12.sp,
            fontWeight = FontWeight.SemiBold,
            modifier = Modifier.clickable(onClick = onAuto).padding(end = 8.dp),
        )
        Box(Modifier.padding(end = 6.dp).size(22.dp).clickable(onClick = onSettings), contentAlignment = Alignment.Center) {
            FooterGear(muted)
        }
    }
}

@Composable
fun ForgeWatermark(dark: Boolean, modifier: Modifier = Modifier) {
    val ink = if (dark) Color.White.copy(alpha = 0.85f) else Color(0xFF131722)
    Canvas(modifier.size(22.dp)) {
        withTransform({
            scale(size.width / 64f, size.height / 64f, Offset.Zero)
        }) {
            fun skew(x: Float, y: Float) = Offset(x + (y - 32f) * -0.21f + 5f, y)
            fun poly(points: List<Offset>) {
                val path = Path().apply {
                    val first = skew(points.first().x, points.first().y)
                    moveTo(first.x, first.y)
                    points.drop(1).forEach {
                        val p = skew(it.x, it.y)
                        lineTo(p.x, p.y)
                    }
                    close()
                }
                drawPath(path, ink)
            }
            poly(listOf(Offset(12f, 10f), Offset(26f, 10f), Offset(18f, 54f), Offset(4f, 54f)))
            poly(listOf(Offset(26f, 10f), Offset(56f, 10f), Offset(51f, 24f), Offset(21f, 24f)))
            poly(listOf(Offset(23f, 32f), Offset(47f, 32f), Offset(42f, 46f), Offset(18f, 46f)))
        }
    }
}

private fun utcNow(): String {
    val fmt = DateTimeFormatter.ofPattern("HH:mm:ss 'UTC'")
    return ZonedDateTime.now(ZoneOffset.UTC).format(fmt)
}

@Composable
private fun FooterStar(color: Color) {
    Canvas(Modifier.size(16.dp)) {
        val path = Path().apply {
            moveTo(8f, 1.2f)
            lineTo(9.8f, 5.6f)
            lineTo(14.6f, 6f)
            lineTo(11f, 9f)
            lineTo(12.1f, 13.6f)
            lineTo(8f, 11.2f)
            lineTo(3.9f, 13.6f)
            lineTo(5f, 9f)
            lineTo(1.4f, 6f)
            lineTo(6.2f, 5.6f)
            close()
        }
        drawPath(path, color, style = Stroke(1.3f, cap = StrokeCap.Round, join = StrokeJoin.Round))
    }
}

@Composable
private fun FooterGear(color: Color) {
    Canvas(Modifier.size(16.dp)) {
        drawCircle(color, radius = 3.2f, center = Offset(8f, 8f), style = Stroke(1.3f))
        drawCircle(color, radius = 6.2f, center = Offset(8f, 8f), style = Stroke(1.2f))
    }
}

@Composable
private fun RailGlyph(tool: RailTool, color: Color, modifier: Modifier) {
    Canvas(modifier) {
        val stroke = Stroke(width = 1.6f, cap = StrokeCap.Round, join = StrokeJoin.Round)
        withTransform({ scale(size.width / 24f, size.height / 24f, Offset.Zero) }) {
            when (tool) {
                RailTool.CURSOR -> {
                    drawLine(color, Offset(12f, 4f), Offset(12f, 20f), 1.6f, StrokeCap.Round)
                    drawLine(color, Offset(4f, 12f), Offset(20f, 12f), 1.6f, StrokeCap.Round)
                }
                RailTool.TREND -> drawLine(color, Offset(5f, 18f), Offset(19f, 6f), 1.6f, StrokeCap.Round)
                RailTool.HLINE -> {
                    drawLine(color, Offset(4f, 12f), Offset(20f, 12f), 1.6f, StrokeCap.Round)
                    drawCircle(color, 2f, Offset(8f, 12f))
                }
                RailTool.CHANNEL -> {
                    drawLine(color, Offset(4f, 7f), Offset(20f, 7f), 1.4f, StrokeCap.Round)
                    drawLine(color, Offset(4f, 12f), Offset(20f, 12f), 1.4f, StrokeCap.Round)
                    drawLine(color, Offset(4f, 17f), Offset(20f, 17f), 1.4f, StrokeCap.Round)
                }
                RailTool.FORK -> {
                    drawLine(color, Offset(12f, 19f), Offset(12f, 8f), 1.5f, StrokeCap.Round)
                    drawLine(color, Offset(12f, 8f), Offset(5f, 4f), 1.5f, StrokeCap.Round)
                    drawLine(color, Offset(12f, 8f), Offset(19f, 4f), 1.5f, StrokeCap.Round)
                }
                RailTool.BRUSH -> drawPath(
                    Path().apply {
                        moveTo(5f, 16f)
                        cubicTo(8f, 8f, 14f, 8f, 16f, 12f)
                        cubicTo(18f, 16f, 14f, 20f, 19f, 18f)
                    },
                    color,
                    style = stroke,
                )
                RailTool.TEXT -> {
                    drawLine(color, Offset(6f, 6f), Offset(18f, 6f), 1.6f, StrokeCap.Round)
                    drawLine(color, Offset(12f, 6f), Offset(12f, 18f), 1.6f, StrokeCap.Round)
                }
                RailTool.ICON -> drawPath(
                    Path().apply {
                        moveTo(12f, 18f)
                        cubicTo(7f, 14f, 5f, 11f, 7f, 8f)
                        cubicTo(9f, 5.5f, 12f, 7f, 12f, 9f)
                        cubicTo(12f, 7f, 15f, 5.5f, 17f, 8f)
                        cubicTo(19f, 11f, 17f, 14f, 12f, 18f)
                        close()
                    },
                    color,
                    style = stroke,
                )
                RailTool.MEASURE -> {
                    drawLine(color, Offset(6f, 18f), Offset(18f, 6f), 1.5f, StrokeCap.Round)
                    drawLine(color, Offset(6f, 18f), Offset(9f, 15f), 1.4f, StrokeCap.Round)
                    drawLine(color, Offset(15f, 9f), Offset(18f, 6f), 1.4f, StrokeCap.Round)
                }
                RailTool.ZOOM -> {
                    drawCircle(color, 5f, Offset(11f, 11f), style = stroke)
                    drawLine(color, Offset(15f, 15f), Offset(19f, 19f), 1.6f, StrokeCap.Round)
                    drawLine(color, Offset(11f, 8.5f), Offset(11f, 13.5f), 1.3f, StrokeCap.Round)
                    drawLine(color, Offset(8.5f, 11f), Offset(13.5f, 11f), 1.3f, StrokeCap.Round)
                }
                RailTool.MAGNET -> drawPath(
                    Path().apply {
                        moveTo(7f, 11f)
                        lineTo(7f, 15f)
                        cubicTo(7f, 19f, 17f, 19f, 17f, 15f)
                        lineTo(17f, 11f)
                        moveTo(7f, 8f)
                        lineTo(7f, 13f)
                        moveTo(17f, 8f)
                        lineTo(17f, 13f)
                    },
                    color,
                    style = stroke,
                )
                RailTool.PENCIL -> drawLine(color, Offset(6f, 18f), Offset(18f, 6f), 1.6f, StrokeCap.Round)
                RailTool.LOCK -> {
                    drawRoundRect(color, androidx.compose.ui.geometry.Offset(7f, 11f), androidx.compose.ui.geometry.Size(10f, 8f), androidx.compose.ui.geometry.CornerRadius(1.5f, 1.5f), style = stroke)
                    drawPath(
                        Path().apply {
                            moveTo(9f, 11f)
                            lineTo(9f, 8f)
                            cubicTo(9f, 5.5f, 15f, 5.5f, 15f, 8f)
                            lineTo(15f, 11f)
                        },
                        color,
                        style = stroke,
                    )
                }
                RailTool.EYE -> {
                    drawPath(
                        Path().apply {
                            moveTo(3f, 12f)
                            cubicTo(6f, 7f, 18f, 7f, 21f, 12f)
                            cubicTo(18f, 17f, 6f, 17f, 3f, 12f)
                            close()
                        },
                        color,
                        style = stroke,
                    )
                    drawCircle(color, 2f, Offset(12f, 12f))
                }
                RailTool.TRASH -> {
                    drawLine(color, Offset(8f, 7f), Offset(16f, 7f), 1.4f, StrokeCap.Round)
                    drawLine(color, Offset(9f, 7f), Offset(9f, 18f), 1.4f, StrokeCap.Round)
                    drawLine(color, Offset(15f, 7f), Offset(15f, 18f), 1.4f, StrokeCap.Round)
                    drawLine(color, Offset(7f, 18f), Offset(17f, 18f), 1.4f, StrokeCap.Round)
                    drawLine(color, Offset(10f, 5f), Offset(14f, 5f), 1.4f, StrokeCap.Round)
                }
            }
        }
    }
}
