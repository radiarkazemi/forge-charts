package com.forge.charts.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.forge.charts.MarketViewModel
import com.forge.charts.engine.Interval
import com.forge.charts.engine.Overlay
import com.forge.charts.engine.Symbol
import com.forge.charts.engine.SymbolType
import com.forge.charts.engine.bollinger
import com.forge.charts.engine.ema
import com.forge.charts.engine.formatChange
import com.forge.charts.engine.formatPrice
import com.forge.charts.engine.isSessionOpen
import com.forge.charts.engine.selectedChartType
import com.forge.charts.engine.selectedInterval
import com.forge.charts.engine.selectedSymbol
import com.forge.charts.engine.sma

/** Chart pane matching the mobile web widget: rail, legend, plot, date-range footer. */
@Composable
fun ChartScreen(
    viewModel: MarketViewModel,
    followToken: Int,
    onWatchlist: () -> Unit,
    onSettings: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val state = viewModel.state
    val saved = state.saved
    val symbol = saved.selectedSymbol()
    val interval = saved.selectedInterval()
    val dark = saved.dark
    val background = if (dark) Ink else Color.White
    val quote = state.header ?: state.quotes[symbol.ticker]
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
    var tool by remember { mutableStateOf(DrawTool.PAN) }
    var toolsOpen by remember { mutableStateOf(true) }
    var auto by remember { mutableStateOf(true) }
    var resetScale by remember { mutableIntStateOf(0) }
    val left = if (toolsOpen) 40.dp else 8.dp

    Box(modifier.fillMaxSize().background(background)) {
        CandleChart(
            bars = state.bars,
            interval = interval,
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
            insetLeft = left,
            insetTop = 78.dp,
            insetRight = 72.dp,
            insetBottom = 54.dp,
            resetScale = resetScale,
            onAutoScale = { auto = it },
            modifier = Modifier.fillMaxSize().padding(bottom = 34.dp),
        )
        if (toolsOpen) {
            DrawingRail(
                dark = dark,
                tool = tool,
                onTool = { tool = it },
                onCollapse = { toolsOpen = false },
                modifier = Modifier.align(Alignment.TopStart).fillMaxHeight().padding(bottom = 34.dp),
            )
        } else {
            Text(
                "›",
                color = if (dark) Color(0xFFD1D4DC) else Ink,
                fontSize = 18.sp,
                modifier = Modifier.align(Alignment.CenterStart).clickable { toolsOpen = true }.padding(4.dp),
            )
        }
        ChartLegend(
            dark = dark,
            title = legendTitle(symbol, interval),
            price = quote?.let { formatPrice(it.price, symbol.precision) },
            change = quote?.let { formatChange(it.change, it.changePercent, symbol.precision) },
            changeUp = quote?.let { it.changePercent > 0.0 },
            session = sessionLine(symbol),
            open = isSessionOpen(symbol.type),
            modifier = Modifier.align(Alignment.TopStart).fillMaxWidth().padding(start = left + 6.dp, end = 76.dp, top = 4.dp),
        )
        ForgeWatermark(
            dark = dark,
            modifier = Modifier.align(Alignment.BottomStart).padding(start = left + 8.dp, bottom = 46.dp),
        )
        ChartFooter(
            dark = dark,
            auto = auto,
            onWatchlist = onWatchlist,
            onAuto = { resetScale++ },
            onSettings = onSettings,
            modifier = Modifier.align(Alignment.BottomCenter),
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
                modifier = Modifier.align(Alignment.TopCenter).padding(top = 72.dp)
                    .clip(RoundedCornerShape(8.dp)).background(Blue).padding(horizontal = 10.dp, vertical = 6.dp),
            )
        }
        if (state.error != null && state.bars.isNotEmpty()) {
            Text(
                state.error,
                color = Color.White,
                fontSize = 12.sp,
                modifier = Modifier.align(Alignment.BottomCenter).padding(bottom = 34.dp).fillMaxWidth()
                    .background(Down).clickable { viewModel.retry() }.padding(horizontal = 12.dp, vertical = 6.dp),
            )
        }
    }
}

private fun legendTitle(symbol: Symbol, interval: Interval): String {
    val resolution = when (interval) {
        Interval.M1 -> "1"
        Interval.M5 -> "5"
        Interval.M15 -> "15"
        Interval.M30 -> "30"
        Interval.H1 -> "60"
        Interval.H4 -> "240"
        Interval.D1 -> "1D"
        Interval.W1 -> "1W"
        Interval.MN -> "1M"
    }
    return "${symbol.name} · $resolution · Forge"
}

private fun sessionLine(symbol: Symbol): String = when (symbol.type) {
    SymbolType.CRYPTO -> "Session · 24x7"
    SymbolType.STOCK, SymbolType.INDEX -> "Session · LQ 0700-0927 · Open 0930-1600"
    else -> "Session · Open 1700-1700"
}
