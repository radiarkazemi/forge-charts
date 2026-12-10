package com.forge.charts.ui

import androidx.compose.ui.graphics.Color
import com.forge.charts.engine.ChartType

val Ink = Color(0xFF131722)
val Muted = Color(0xFF787B86)
val Blue = Color(0xFF2962FF)
val Up = Color(0xFF089981)
val Down = Color(0xFFF23645)
val UpDark = Color(0xFF26A69A)
val DownDark = Color(0xFFEF5350)
val Sheet = Color(0xFF1E222D)
val Raised = Color(0xFF2A2E39)

data class ChartPalette(val background: Color, val ink: Color, val colors: Map<String, Color>)

fun chartPalette(dark: Boolean, type: ChartType): ChartPalette {
    val colored = dark || type == ChartType.COLORED || type == ChartType.HEIKIN
    val background = if (dark) Ink else Color.White
    val ink = if (dark) Color(0xFFD1D4DC) else Ink
    val up = if (colored) if (dark) UpDark else Up else background
    val down = if (colored) if (dark) DownDark else Down else ink
    val colors = mapOf(
        "grid" to if (dark) Color(0xFF2A2E39) else Color(0xFFF0F3FA),
        "wick" to ink,
        "upBody" to up,
        "downBody" to down,
        "upStroke" to if (colored) up else ink,
        "downStroke" to if (colored) down else ink,
        "text" to if (dark) Muted else Ink,
        "textBold" to ink,
        "last" to if (dark) Color(0xFF9598A1) else Ink,
        "hline" to Blue,
        "trend" to Blue,
        "tag" to Blue,
        "crossTag" to if (dark) Color(0xFF363A45) else Ink,
        "cross" to Color(0xFF9598A1),
        "watermark" to ink.copy(alpha = 0.14f),
        "line" to Blue,
        "area" to Up.copy(alpha = 0.18f),
        "sma" to Blue,
        "ema" to Color(0xFFFF6D00),
        "boll" to Color(0xFF9E9E9E),
        "volumeUp" to Up.copy(alpha = 0.45f),
        "volumeDown" to Down.copy(alpha = 0.45f),
    )
    return ChartPalette(background, ink, colors)
}

fun quoteColor(percent: Double, dark: Boolean): Color = when {
    percent > 0.0 -> if (dark) UpDark else Up
    percent < 0.0 -> if (dark) DownDark else Down
    else -> Muted
}
