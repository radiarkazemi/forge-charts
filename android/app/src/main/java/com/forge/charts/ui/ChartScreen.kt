package com.forge.charts.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.forge.charts.MarketViewModel
import com.forge.charts.engine.Overlay
import com.forge.charts.engine.bollinger
import com.forge.charts.engine.ema
import com.forge.charts.engine.selectedChartType
import com.forge.charts.engine.selectedInterval
import com.forge.charts.engine.selectedSymbol
import com.forge.charts.engine.sma

/** Full-bleed chart. Chrome around it matches the web app's mobile shell. */
@Composable
fun ChartScreen(
    viewModel: MarketViewModel,
    tool: DrawTool,
    followToken: Int,
    modifier: Modifier = Modifier,
) {
    val state = viewModel.state
    val saved = state.saved
    val symbol = saved.selectedSymbol()
    val dark = saved.dark
    val background = if (dark) Ink else Color.White
    val closes = state.bars.map { it.close }
    val overlays = buildList {
        if (saved.showBollinger) {
            val bands = bollinger(closes, 20)
            add(Overlay("boll", bands.upper))
            add(Overlay("sma", bands.mid))
            add(Overlay("boll", bands.lower))
        } else if (saved.showSma) {
            add(Overlay("sma", sma(closes, 20)))
        }
        if (saved.showEma) add(Overlay("ema", ema(closes, 21)))
    }
    val userLines = saved.hLines[symbol.ticker].orEmpty()
    val alertLines = saved.alerts.filter { it.active && it.ticker == symbol.ticker }.map { it.price }

    Box(modifier.fillMaxSize().background(background)) {
        CandleChart(
            bars = state.bars,
            interval = saved.selectedInterval(),
            type = saved.selectedChartType(),
            precision = symbol.precision,
            dark = dark,
            showVolume = saved.showVolume,
            overlays = overlays,
            hLines = userLines + alertLines,
            erasableLines = userLines,
            trends = saved.trends[symbol.ticker].orEmpty(),
            tool = tool,
            followToken = followToken,
            onPlaceHLine = viewModel::addHLine,
            onPlaceTrend = viewModel::addTrend,
            onErase = { hit ->
                when (hit) {
                    is EraseHit.Horizontal -> viewModel.removeHLine(hit.index)
                    is EraseHit.Trend -> viewModel.removeTrend(hit.index)
                }
            },
            onCrosshair = {},
            modifier = Modifier.fillMaxSize(),
        )
        if (state.loading && state.bars.isEmpty()) {
            CircularProgressIndicator(Modifier.align(Alignment.Center), color = Blue, strokeWidth = 2.dp)
        }
        state.error?.let { message ->
            if (state.bars.isEmpty()) {
                Text(message, color = Down, modifier = Modifier.align(Alignment.Center).padding(24.dp), fontSize = 14.sp)
            }
        }
        if (tool != DrawTool.PAN) {
            Text(
                when (tool) {
                    DrawTool.HLINE -> "Tap a price to place a line"
                    DrawTool.TREND -> "Tap the start, then the end"
                    DrawTool.ERASE -> "Tap a drawing to remove it"
                    DrawTool.PAN -> ""
                },
                color = Color.White,
                fontSize = 12.sp,
                fontWeight = FontWeight.SemiBold,
                modifier = Modifier.align(Alignment.TopCenter).padding(top = 8.dp)
                    .clip(RoundedCornerShape(8.dp)).background(Blue).padding(horizontal = 10.dp, vertical = 6.dp),
            )
        }
        if (state.error != null && state.bars.isNotEmpty()) {
            Text(
                state.error,
                color = Color.White,
                fontSize = 12.sp,
                modifier = Modifier.align(Alignment.BottomCenter).fillMaxWidth().background(Down)
                    .clickable { viewModel.retry() }.padding(horizontal = 12.dp, vertical = 6.dp),
            )
        }
    }
}
