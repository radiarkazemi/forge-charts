package com.forge.charts.ui

import androidx.compose.foundation.Canvas
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.unit.dp

enum class ForgeIcon { WATCHLIST, CHART, EXPLORE, COMMUNITY, MENU, DRAW, INDICATORS, MORE, BOLT }

@Composable
fun ForgeGlyph(icon: ForgeIcon, tint: Color, modifier: Modifier = Modifier) {
    Canvas(modifier) {
        val stroke = Stroke(width = 1.7f, cap = StrokeCap.Round, join = StrokeJoin.Round)
        withTransform({ scale(size.width / 24f, size.height / 24f, pivot = Offset.Zero) }) {
            when (icon) {
                ForgeIcon.WATCHLIST -> drawPath(
                    Path().apply {
                        moveTo(6f, 4f)
                        lineTo(17f, 4f)
                        lineTo(17f, 20.5f)
                        lineTo(11.5f, 16.5f)
                        lineTo(6f, 20.5f)
                        close()
                    },
                    tint,
                    style = stroke,
                )
                ForgeIcon.CHART -> {
                    candle(tint, stroke, 7f, 9f, 16f)
                    candle(tint, stroke, 12f, 6f, 16f)
                    candle(tint, stroke, 17f, 11f, 16f)
                }
                ForgeIcon.EXPLORE -> {
                    drawCircle(tint, radius = 7.2f, center = Offset(12f, 12f), style = stroke)
                    drawLine(tint, Offset(12f, 7f), Offset(14.5f, 12f), strokeWidth = 1.7f, cap = StrokeCap.Round)
                    drawLine(tint, Offset(14.5f, 12f), Offset(10f, 13.5f), strokeWidth = 1.7f, cap = StrokeCap.Round)
                }
                ForgeIcon.COMMUNITY -> {
                    drawCircle(tint, 2.3f, Offset(9f, 8f), style = stroke)
                    drawCircle(tint, 2.3f, Offset(15.5f, 8.5f), style = stroke)
                    drawPath(
                        Path().apply {
                            moveTo(4.5f, 18.5f)
                            cubicTo(4.5f, 15f, 7f, 13.5f, 9.2f, 13.5f)
                            cubicTo(11.4f, 13.5f, 12.2f, 15f, 13f, 15f)
                            cubicTo(14.2f, 15f, 14.6f, 13.8f, 16.4f, 13.8f)
                            cubicTo(18.6f, 13.8f, 20.5f, 15.4f, 20.5f, 18.5f)
                        },
                        tint,
                        style = stroke,
                    )
                }
                ForgeIcon.MENU -> {
                    drawLine(tint, Offset(5f, 7f), Offset(19f, 7f), 1.8f, StrokeCap.Round)
                    drawLine(tint, Offset(5f, 12f), Offset(19f, 12f), 1.8f, StrokeCap.Round)
                    drawLine(tint, Offset(5f, 17f), Offset(19f, 17f), 1.8f, StrokeCap.Round)
                }
                ForgeIcon.DRAW -> drawPath(
                    Path().apply {
                        moveTo(4f, 17.5f)
                        lineTo(14.5f, 7f)
                        lineTo(17f, 9.5f)
                        lineTo(6.5f, 20f)
                        lineTo(4f, 20f)
                        close()
                        moveTo(13.4f, 5.8f)
                        lineTo(15.2f, 4f)
                        lineTo(20f, 8.8f)
                        lineTo(18.2f, 10.6f)
                    },
                    tint,
                    style = stroke,
                )
                ForgeIcon.INDICATORS -> {
                    drawLine(tint, Offset(6f, 18f), Offset(6f, 12f), 1.8f, StrokeCap.Round)
                    drawLine(tint, Offset(12f, 18f), Offset(12f, 7f), 1.8f, StrokeCap.Round)
                    drawLine(tint, Offset(18f, 18f), Offset(18f, 10f), 1.8f, StrokeCap.Round)
                    drawLine(tint, Offset(5f, 14f), Offset(12f, 8f), 1.4f, StrokeCap.Round)
                    drawLine(tint, Offset(12f, 8f), Offset(19f, 12f), 1.4f, StrokeCap.Round)
                }
                ForgeIcon.MORE -> {
                    drawCircle(tint, 1.3f, Offset(6f, 12f))
                    drawCircle(tint, 1.3f, Offset(12f, 12f))
                    drawCircle(tint, 1.3f, Offset(18f, 12f))
                }
                ForgeIcon.BOLT -> drawPath(
                    Path().apply {
                        moveTo(13f, 2.5f)
                        lineTo(5.5f, 13.5f)
                        lineTo(11f, 13.5f)
                        lineTo(10f, 21.5f)
                        lineTo(18.5f, 10f)
                        lineTo(12.5f, 10f)
                        close()
                    },
                    tint,
                )
            }
        }
    }
}

private fun androidx.compose.ui.graphics.drawscope.DrawScope.candle(
    tint: Color,
    stroke: Stroke,
    x: Float,
    top: Float,
    bottom: Float,
) {
    drawLine(tint, Offset(x, top - 2.4f), Offset(x, bottom + 2.4f), strokeWidth = 1.4f)
    drawRect(tint, Offset(x - 1.7f, top), Size(3.4f, bottom - top), style = stroke)
}
