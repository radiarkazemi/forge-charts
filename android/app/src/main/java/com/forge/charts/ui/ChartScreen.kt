package com.forge.charts.ui

import android.Manifest
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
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
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.forge.charts.MarketViewModel
import com.forge.charts.engine.Bar
import com.forge.charts.engine.ChartType
import com.forge.charts.engine.Interval
import com.forge.charts.engine.Overlay
import com.forge.charts.engine.Symbol
import com.forge.charts.engine.bollinger
import com.forge.charts.engine.ema
import com.forge.charts.engine.formatChange
import com.forge.charts.engine.formatPrice
import com.forge.charts.engine.isSessionOpen
import com.forge.charts.engine.selectedChartType
import com.forge.charts.engine.selectedInterval
import com.forge.charts.engine.selectedSymbol
import com.forge.charts.engine.sma

private enum class ChartSheet { INTERVAL, TYPE, DRAW, INDICATORS, MORE, FORGE, CURRENCY, ALERT }

@Composable
fun ChartScreen(viewModel: MarketViewModel, onSearch: () -> Unit) {
    val state = viewModel.state
    val saved = state.saved
    val symbol = saved.selectedSymbol()
    val interval = saved.selectedInterval()
    val type = saved.selectedChartType()
    val dark = saved.dark
    val background = if (dark) Ink else Color.White
    val ink = if (dark) Color(0xFFD1D4DC) else Ink
    val quote = state.header ?: state.quotes[symbol.ticker]
    val next = saved.watchlist.firstOrNull { it != symbol.ticker }?.let { com.forge.charts.engine.Symbols.find(it) }
    var sheet by remember { mutableStateOf<ChartSheet?>(null) }
    var tool by remember { mutableStateOf(DrawTool.PAN) }
    var followToken by remember { mutableIntStateOf(0) }
    var cross by remember { mutableStateOf<Bar?>(null) }
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { }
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
    val open = remember(symbol.ticker) { isSessionOpen(symbol.type) }

    Box(Modifier.fillMaxSize().background(background)) {
    Column(Modifier.fillMaxSize()) {
        Column(Modifier.statusBarsPadding().padding(horizontal = 12.dp, vertical = 6.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                SymbolBadge(symbol)
                Spacer(Modifier.width(8.dp))
                Text(
                    symbol.name,
                    color = ink,
                    fontWeight = FontWeight.Bold,
                    fontSize = 16.sp,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f).clickable(onClick = onSearch),
                )
                Box(
                    Modifier.padding(horizontal = 6.dp).size(8.dp).clip(CircleShape).background(if (open) Up else Muted),
                )
                CurrencyChip(symbol.currency, dark) { sheet = ChartSheet.CURRENCY }
            }
            Spacer(Modifier.height(2.dp))
            if (cross != null) {
                val bar = cross!!
                Text(
                    "O ${formatPrice(bar.open, symbol.precision)}   H ${formatPrice(bar.high, symbol.precision)}   L ${formatPrice(bar.low, symbol.precision)}   C ${formatPrice(bar.close, symbol.precision)}",
                    color = ink,
                    fontSize = 13.sp,
                    fontWeight = FontWeight.SemiBold,
                    fontFamily = FontFamily.SansSerif,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            } else if (quote != null) {
                Row(verticalAlignment = Alignment.Bottom) {
                    Text(
                        formatPrice(quote.price, symbol.precision),
                        color = ink,
                        fontWeight = FontWeight.Bold,
                        fontSize = 22.sp,
                        fontFamily = FontFamily.SansSerif,
                    )
                    Spacer(Modifier.width(8.dp))
                    Text(
                        formatChange(quote.change, quote.changePercent, symbol.precision),
                        color = quoteColor(quote.changePercent, dark),
                        fontWeight = FontWeight.SemiBold,
                        fontSize = 15.sp,
                        modifier = Modifier.padding(bottom = 2.dp),
                    )
                }
            } else {
                Text("—", color = Muted, fontSize = 22.sp, fontWeight = FontWeight.Bold)
            }
        }
        Box(Modifier.weight(1f).fillMaxWidth()) {
            CandleChart(
                bars = state.bars,
                interval = interval,
                type = type,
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
                onCrosshair = { cross = it },
                modifier = Modifier.fillMaxSize(),
            )
            ChartTypeButton(dark, Modifier.align(Alignment.TopStart).padding(8.dp)) { sheet = ChartSheet.TYPE }
            Box(
                Modifier.align(Alignment.BottomEnd).padding(end = 8.dp, bottom = 36.dp).size(36.dp)
                    .clip(CircleShape).background(Color(0xFF7E57C2)).clickable { followToken++ },
                contentAlignment = Alignment.Center,
            ) {
                ForgeGlyph(ForgeIcon.BOLT, Color.White, Modifier.size(18.dp))
            }
            if (state.loading && state.bars.isEmpty()) {
                CircularProgressIndicator(Modifier.align(Alignment.Center), color = Blue, strokeWidth = 2.dp)
            }
            state.error?.let { message ->
                if (state.bars.isEmpty()) {
                    Text(
                        message,
                        color = Down,
                        modifier = Modifier.align(Alignment.Center).padding(24.dp),
                        fontSize = 14.sp,
                    )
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
        }
        if (state.error != null && state.bars.isNotEmpty()) {
            Text(
                state.error,
                color = Color.White,
                fontSize = 12.sp,
                modifier = Modifier.fillMaxWidth().background(Down).clickable { viewModel.retry() }.padding(horizontal = 12.dp, vertical = 6.dp),
            )
        }
        ChartToolbar(
            symbol = symbol,
            interval = interval,
            next = next,
            onSymbol = onSearch,
            onInterval = { sheet = ChartSheet.INTERVAL },
            onNext = { next?.let { viewModel.select(it.ticker) } },
            onDraw = { sheet = ChartSheet.DRAW },
            onIndicators = { sheet = ChartSheet.INDICATORS },
            onForge = { sheet = ChartSheet.FORGE },
            onMore = { sheet = ChartSheet.MORE },
            drawActive = tool != DrawTool.PAN,
        )
    }
    }

    sheet?.let { which ->
        ForgeSheet(onDismiss = { sheet = null }) {
            when (which) {
                ChartSheet.INTERVAL -> IntervalPicker(interval) {
                    viewModel.setInterval(it)
                    sheet = null
                }
                ChartSheet.TYPE -> TypePicker(type) {
                    viewModel.setChartType(it)
                    sheet = null
                }
                ChartSheet.DRAW -> DrawPicker(tool) {
                    tool = it
                    sheet = null
                }
                ChartSheet.INDICATORS -> IndicatorPicker(saved.showVolume, saved.showSma, saved.showEma, saved.showBollinger, viewModel)
                ChartSheet.MORE -> MoreActions(
                    onAlert = { sheet = ChartSheet.ALERT },
                    onRealtime = { followToken++; sheet = null },
                    onUndo = { viewModel.undoDrawing(); sheet = null },
                    onClear = { viewModel.clearDrawings(); sheet = null },
                )
                ChartSheet.FORGE -> MoreActions(
                    onAlert = { sheet = ChartSheet.ALERT },
                    onRealtime = { followToken++; sheet = null },
                    onUndo = { viewModel.undoDrawing(); sheet = null },
                    onClear = { viewModel.clearDrawings(); sheet = null },
                )
                ChartSheet.CURRENCY -> Text(
                    "${symbol.ticker} is quoted in ${symbol.currency}. Forge does not convert currencies.",
                    color = Color.White,
                    modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
                )
                ChartSheet.ALERT -> AlertComposer(
                    price = quote?.price ?: state.bars.lastOrNull()?.close ?: 0.0,
                    precision = symbol.precision,
                    onSave = { price, above ->
                        if (Build.VERSION.SDK_INT >= 33) permission.launch(Manifest.permission.POST_NOTIFICATIONS)
                        viewModel.addAlert(price, above)
                        sheet = null
                    },
                )
            }
        }
    }
}

@Composable
private fun SymbolBadge(symbol: Symbol) {
    val gold = symbol.ticker.startsWith("XAU")
    val color = when {
        gold -> Color(0xFFD4A017)
        symbol.type == com.forge.charts.engine.SymbolType.CRYPTO -> Color(0xFFF7931A)
        symbol.type == com.forge.charts.engine.SymbolType.FOREX -> Blue
        symbol.type == com.forge.charts.engine.SymbolType.INDEX -> Color(0xFF5C6BC0)
        symbol.type == com.forge.charts.engine.SymbolType.COMMODITY -> Color(0xFF8D6E63)
        else -> Up
    }
    Box(Modifier.size(22.dp).clip(CircleShape).background(color), contentAlignment = Alignment.Center) {
        if (gold) {
            Box(Modifier.size(12.dp).border(1.5.dp, Color(0xFFFFF3C4), CircleShape))
        } else {
            Text(symbol.ticker.take(1), color = Color.White, fontSize = 11.sp, fontWeight = FontWeight.Bold)
        }
    }
}

@Composable
private fun CurrencyChip(currency: String, dark: Boolean, onClick: () -> Unit) {
    val border = if (dark) Raised else Color(0xFFE0E3EB)
    val ink = if (dark) Color(0xFFD1D4DC) else Ink
    Row(
        Modifier.clip(RoundedCornerShape(8.dp)).border(1.dp, border, RoundedCornerShape(8.dp)).clickable(onClick = onClick).padding(horizontal = 10.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(currency, color = ink, fontWeight = FontWeight.SemiBold, fontSize = 13.sp)
        Text("  ▾", color = Muted, fontSize = 11.sp)
    }
}

@Composable
private fun ChartTypeButton(dark: Boolean, modifier: Modifier, onClick: () -> Unit) {
    val border = if (dark) Raised else Color(0xFFE0E3EB)
    val bg = if (dark) Color(0xFF1E222D) else Color.White
    Row(
        modifier.size(width = 46.dp, height = 32.dp).clip(RoundedCornerShape(8.dp)).background(bg).border(1.dp, border, RoundedCornerShape(8.dp)).clickable(onClick = onClick),
        horizontalArrangement = Arrangement.Center,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        ForgeGlyph(ForgeIcon.CHART, if (dark) Color.White else Ink, Modifier.size(16.dp))
        Text("▾", color = Muted, fontSize = 10.sp)
    }
}

@Composable
private fun ChartToolbar(
    symbol: Symbol,
    interval: Interval,
    next: Symbol?,
    onSymbol: () -> Unit,
    onInterval: () -> Unit,
    onNext: () -> Unit,
    onDraw: () -> Unit,
    onIndicators: () -> Unit,
    onForge: () -> Unit,
    onMore: () -> Unit,
    drawActive: Boolean,
) {
    Row(
        Modifier.fillMaxWidth().height(52.dp).background(Color.Black).padding(horizontal = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f).padding(start = 8.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(symbol.ticker, color = Color.White, fontWeight = FontWeight.Bold, fontSize = 15.sp, modifier = Modifier.clickable(onClick = onSymbol))
                Spacer(Modifier.width(10.dp))
                Text(interval.label, color = Color.White, fontWeight = FontWeight.Bold, fontSize = 15.sp, modifier = Modifier.clickable(onClick = onInterval))
            }
            if (next != null) {
                Text(next.ticker, color = Color.White.copy(alpha = 0.38f), fontSize = 12.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.clickable(onClick = onNext))
            }
        }
        ToolButton(ForgeIcon.DRAW, drawActive, onDraw)
        ToolButton(ForgeIcon.INDICATORS, false, onIndicators)
        Box(
            Modifier.padding(horizontal = 6.dp).size(30.dp).clip(RoundedCornerShape(6.dp)).background(Down).clickable(onClick = onForge),
            contentAlignment = Alignment.Center,
        ) {
            Text("F", color = Color.White, fontWeight = FontWeight.Black, fontSize = 16.sp)
        }
        ToolButton(ForgeIcon.MORE, false, onMore)
    }
}

@Composable
private fun ToolButton(icon: ForgeIcon, active: Boolean, onClick: () -> Unit) {
    Box(Modifier.size(42.dp).clip(RoundedCornerShape(8.dp)).clickable(onClick = onClick), contentAlignment = Alignment.Center) {
        ForgeGlyph(icon, if (active) Blue else Color(0xFFD1D4DC), Modifier.size(22.dp))
    }
}
