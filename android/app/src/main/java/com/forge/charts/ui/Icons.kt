package com.forge.charts.ui

import androidx.compose.foundation.Canvas
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.unit.dp

enum class ForgeIcon { WATCHLIST, CHART, ALERTS, MENU, DRAW, INDICATORS, MORE, PERSON, SEARCH, PLUS, CLOSE }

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
                ForgeIcon.CHART -> drawPath(
                    Path().apply {
                        moveTo(4f, 16f)
                        lineTo(4f, 10f)
                        lineTo(8.5f, 7f)
                        lineTo(13f, 12f)
                        lineTo(17.5f, 5.5f)
                        lineTo(17.5f, 16f)
                    },
                    tint,
                    style = stroke,
                )
                ForgeIcon.ALERTS -> {
                    drawPath(
                        Path().apply {
                            moveTo(12f, 4.2f)
                            cubicTo(15.2f, 4.2f, 17.6f, 6.6f, 17.6f, 9.8f)
                            lineTo(17.6f, 13f)
                            lineTo(19f, 15.2f)
                            lineTo(5f, 15.2f)
                            lineTo(6.4f, 13f)
                            lineTo(6.4f, 9.8f)
                            cubicTo(6.4f, 6.6f, 8.8f, 4.2f, 12f, 4.2f)
                            close()
                        },
                        tint,
                        style = stroke,
                    )
                    drawLine(tint, Offset(10f, 17.4f), Offset(14f, 17.4f), 1.6f, StrokeCap.Round)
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
                    drawLine(tint, Offset(5f, 16.5f), Offset(5f, 12f), 1.7f, StrokeCap.Round)
                    drawLine(tint, Offset(9.5f, 16.5f), Offset(9.5f, 7.5f), 1.7f, StrokeCap.Round)
                    drawLine(tint, Offset(14f, 16.5f), Offset(14f, 10f), 1.7f, StrokeCap.Round)
                    drawLine(tint, Offset(18.5f, 16.5f), Offset(18.5f, 5.5f), 1.7f, StrokeCap.Round)
                }
                ForgeIcon.MORE -> {
                    drawCircle(tint, 1.35f, Offset(6f, 12f))
                    drawCircle(tint, 1.35f, Offset(12f, 12f))
                    drawCircle(tint, 1.35f, Offset(18f, 12f))
                }
                ForgeIcon.PERSON -> {
                    drawCircle(tint, 3.1f, Offset(12f, 8f))
                    drawPath(
                        Path().apply {
                            moveTo(6.2f, 18.8f)
                            cubicTo(6.6f, 15.2f, 9f, 13.6f, 12f, 13.6f)
                            cubicTo(15f, 13.6f, 17.4f, 15.2f, 17.8f, 18.8f)
                            close()
                        },
                        tint,
                    )
                }
                ForgeIcon.SEARCH -> {
                    drawCircle(tint, 4.2f, Offset(10.5f, 10.5f))
                    drawLine(tint, Offset(13.6f, 13.6f), Offset(18f, 18f), 1.8f, StrokeCap.Round)
                }
                ForgeIcon.PLUS -> {
                    drawLine(tint, Offset(12f, 6f), Offset(12f, 18f), 1.8f, StrokeCap.Round)
                    drawLine(tint, Offset(6f, 12f), Offset(18f, 12f), 1.8f, StrokeCap.Round)
                }
                ForgeIcon.CLOSE -> {
                    drawLine(tint, Offset(7f, 7f), Offset(17f, 17f), 1.7f, StrokeCap.Round)
                    drawLine(tint, Offset(17f, 7f), Offset(7f, 17f), 1.7f, StrokeCap.Round)
                }
            }
        }
    }
}
