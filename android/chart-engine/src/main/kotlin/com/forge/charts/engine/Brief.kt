package com.forge.charts.engine

data class StructureBrief(
    val title: String,
    val swing: String,
    val body: String,
)

fun structureBrief(bars: List<Bar>): StructureBrief {
    if (bars.size < 20) {
        return StructureBrief(
            title = "Not enough bars",
            swing = "",
            body = "Twenty closes are needed before the range read means anything.",
        )
    }
    val window = bars.takeLast(20)
    val average = sma(bars.map { it.close }, 20).last()
        ?: return StructureBrief("Not enough bars", "", "The 20-bar average is not ready.")
    val last = bars.last().close
    val high = window.maxOf { it.high }
    val low = window.minOf { it.low }
    val span = high - low
    if (span <= 0.0) {
        return StructureBrief("Flat", "No swing", "The last 20 bars printed the same price.")
    }
    val position = (last - low) / span
    val versus = if (last >= average) "above" else "below"
    val place = when {
        position >= 0.66 -> "the top of the 20-bar range"
        position <= 0.33 -> "the bottom of the 20-bar range"
        else -> "the middle of the 20-bar range"
    }
    val title = when {
        last > average && position >= 0.66 -> "Buyers in control"
        last < average && position <= 0.33 -> "Sellers in control"
        else -> "Balanced"
    }
    val recent = bars.takeLast(10)
    val prior = bars.dropLast(10).takeLast(10)
    val swing = when {
        prior.isEmpty() -> ""
        recent.maxOf { it.high } > prior.maxOf { it.high } && recent.minOf { it.low } > prior.minOf { it.low } ->
            "Higher high and higher low"
        recent.maxOf { it.high } < prior.maxOf { it.high } && recent.minOf { it.low } < prior.minOf { it.low } ->
            "Lower high and lower low"
        else -> "Mixed swings"
    }
    return StructureBrief(
        title = title,
        swing = swing,
        body = "Last price is $versus the 20-bar average and in $place.",
    )
}
