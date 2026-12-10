package com.forge.charts.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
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
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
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
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.forge.charts.MarketViewModel
import com.forge.charts.engine.Quote
import com.forge.charts.engine.Symbol
import com.forge.charts.engine.SymbolType
import com.forge.charts.engine.Symbols
import com.forge.charts.engine.formatPrice
import com.forge.charts.engine.structureBrief

@Composable
fun WatchlistScreen(viewModel: MarketViewModel, onOpenChart: () -> Unit, onSearch: () -> Unit) {
    val state = viewModel.state
    val dark = state.saved.dark
    val page = if (dark) Ink else Color.White
    val ink = if (dark) Color(0xFFD1D4DC) else Ink
    MarketPage(title = "Watchlist", dark = dark, action = "Add", onAction = onSearch) {
        LazyColumn(Modifier.fillMaxSize()) {
            items(state.saved.watchlist, key = { it }) { ticker ->
                val symbol = Symbols.find(ticker) ?: return@items
                SymbolRow(
                    symbol = symbol,
                    quote = state.quotes[ticker],
                    selected = ticker == state.saved.ticker,
                    dark = dark,
                    ink = ink,
                    onClick = {
                        viewModel.select(ticker)
                        onOpenChart()
                    },
                    onRemove = { viewModel.removeWatch(ticker) },
                )
            }
        }
    }
}

@Composable
fun ExploreScreen(viewModel: MarketViewModel, onOpenChart: () -> Unit) {
    val state = viewModel.state
    val dark = state.saved.dark
    val ink = if (dark) Color(0xFFD1D4DC) else Ink
    var query by remember { mutableStateOf("") }
    var type by remember { mutableStateOf<SymbolType?>(null) }
    val results = Symbols.search(query, type)
    MarketPage(title = "Explore", dark = dark) {
        SearchField(query, dark, { query = it }, Modifier.padding(horizontal = 16.dp, vertical = 8.dp))
        Row(Modifier.padding(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            FilterPill("All", type == null, dark) { type = null }
            FilterPill("FX", type == SymbolType.FOREX, dark) { type = SymbolType.FOREX }
            FilterPill("Crypto", type == SymbolType.CRYPTO, dark) { type = SymbolType.CRYPTO }
            FilterPill("Index", type == SymbolType.INDEX, dark) { type = SymbolType.INDEX }
        }
        LazyColumn(Modifier.fillMaxSize().padding(top = 8.dp)) {
            items(results, key = { it.ticker }) { symbol ->
                SymbolRow(
                    symbol = symbol,
                    quote = state.quotes[symbol.ticker],
                    selected = symbol.ticker == state.saved.ticker,
                    dark = dark,
                    ink = ink,
                    onClick = {
                        viewModel.select(symbol.ticker)
                        onOpenChart()
                    },
                    onRemove = null,
                )
            }
        }
    }
}

@Composable
fun CommunityScreen(viewModel: MarketViewModel) {
    val state = viewModel.state
    val dark = state.saved.dark
    val ink = if (dark) Color(0xFFD1D4DC) else Ink
    val brief = structureBrief(state.bars)
    var bias by remember { mutableStateOf("Wait") }
    var note by remember { mutableStateOf("") }
    MarketPage(title = "Ideas", dark = dark) {
        Column(Modifier.padding(horizontal = 16.dp, vertical = 8.dp).fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(if (dark) Sheet else Color(0xFFF4F6FA)).padding(14.dp)) {
            Text(brief.title, color = ink, fontWeight = FontWeight.Bold, fontSize = 18.sp)
            if (brief.swing.isNotEmpty()) Text(brief.swing, color = Blue, fontWeight = FontWeight.SemiBold, fontSize = 13.sp, modifier = Modifier.padding(top = 4.dp))
            Text(brief.body, color = Muted, fontSize = 14.sp, modifier = Modifier.padding(top = 6.dp))
            Text("A description of the last 20 bars, not a trade signal.", color = Muted, fontSize = 12.sp, modifier = Modifier.padding(top = 8.dp))
        }
        Row(Modifier.padding(horizontal = 16.dp, vertical = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            listOf("Long", "Short", "Wait").forEach { item ->
                FilterPill(item, bias == item, dark) { bias = item }
            }
        }
        SearchField(note, dark, { note = it }, Modifier.padding(horizontal = 16.dp), placeholder = "Note on ${state.saved.ticker}")
        Box(
            Modifier.padding(horizontal = 16.dp, vertical = 8.dp).clip(RoundedCornerShape(8.dp)).background(Blue).clickable {
                if (note.isNotBlank()) {
                    viewModel.addIdea(bias, note)
                    note = ""
                }
            }.padding(horizontal = 16.dp, vertical = 10.dp),
        ) {
            Text("Save idea", color = Color.White, fontWeight = FontWeight.Bold)
        }
        LazyColumn(Modifier.fillMaxSize()) {
            items(state.saved.ideas, key = { it.id }) { idea ->
                Column(Modifier.fillMaxWidth().clickable { viewModel.removeIdea(idea.id) }.padding(horizontal = 16.dp, vertical = 12.dp)) {
                    Row {
                        Text(idea.ticker, color = ink, fontWeight = FontWeight.Bold)
                        Spacer(Modifier.width(8.dp))
                        Text(idea.bias, color = when (idea.bias) { "Long" -> Up; "Short" -> Down; else -> Muted }, fontWeight = FontWeight.Bold)
                        Spacer(Modifier.weight(1f))
                        Text(formatPrice(idea.price, Symbols.find(idea.ticker)?.precision ?: 2), color = Muted, fontSize = 13.sp)
                    }
                    if (idea.note.isNotEmpty()) Text(idea.note, color = ink, modifier = Modifier.padding(top = 4.dp))
                    Text("Tap to delete", color = Muted, fontSize = 11.sp, modifier = Modifier.padding(top = 4.dp))
                }
            }
        }
    }
}

@Composable
fun MenuScreen(viewModel: MarketViewModel, onAlerts: () -> Unit) {
    val saved = viewModel.state.saved
    val dark = saved.dark
    val ink = if (dark) Color(0xFFD1D4DC) else Ink
    val active = saved.alerts.count { it.active }
    MarketPage(title = "Menu", dark = dark) {
        Column(Modifier.fillMaxSize().padding(horizontal = 8.dp)) {
            MenuRow("Appearance", if (dark) "Dark chart" else "Light chart", ink) { viewModel.setDark(!dark) }
            MenuRow("Alerts", if (active == 0) "None active" else "$active active", ink, onAlerts)
            Text(
                "Forge Charts is the Android terminal. Gold uses the COMEX front month until a broker spot feed is connected. Iran and Faraz symbols stay on the web terminal.",
                color = Muted,
                fontSize = 13.sp,
                modifier = Modifier.padding(16.dp),
            )
        }
    }
}

@Composable
fun AlertsScreen(viewModel: MarketViewModel, onBack: () -> Unit) {
    val state = viewModel.state
    val dark = state.saved.dark
    val ink = if (dark) Color(0xFFD1D4DC) else Ink
    MarketPage(title = "Alerts", dark = dark, action = "Close", onAction = onBack) {
        if (state.saved.alerts.isEmpty()) {
            Text("No alerts yet. Use the red F on the chart to create one.", color = Muted, modifier = Modifier.padding(16.dp))
        }
        LazyColumn {
            items(state.saved.alerts, key = { it.id }) { alert ->
                val precision = Symbols.find(alert.ticker)?.precision ?: 2
                Row(Modifier.fillMaxWidth().clickable { viewModel.removeAlert(alert.id) }.padding(horizontal = 16.dp, vertical = 14.dp), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text(alert.ticker, color = ink, fontWeight = FontWeight.Bold)
                        Text(
                            "${if (alert.above) "Above" else "Below"} ${formatPrice(alert.price, precision)}",
                            color = Muted,
                        )
                    }
                    Text(if (alert.active) "Active" else "Triggered", color = if (alert.active) Blue else Muted, fontWeight = FontWeight.Bold)
                }
            }
        }
    }
}

@Composable
fun SymbolSearch(viewModel: MarketViewModel, onClose: () -> Unit) {
    val dark = viewModel.state.saved.dark
    val ink = if (dark) Color(0xFFD1D4DC) else Ink
    var query by remember { mutableStateOf("") }
    val results = Symbols.search(query)
    MarketPage(title = "Symbol search", dark = dark, action = "Close", onAction = onClose) {
        SearchField(query, dark, { query = it }, Modifier.padding(horizontal = 16.dp, vertical = 8.dp), placeholder = "Symbol or name")
        LazyColumn {
            items(results, key = { it.ticker }) { symbol ->
                Column(
                    Modifier.fillMaxWidth().clickable {
                        viewModel.addWatch(symbol.ticker)
                        viewModel.select(symbol.ticker)
                        onClose()
                    }.padding(horizontal = 16.dp, vertical = 12.dp),
                ) {
                    Text(symbol.ticker, color = ink, fontWeight = FontWeight.Bold)
                    Text(symbol.name, color = Muted, fontSize = 13.sp)
                }
            }
        }
    }
}

@Composable
private fun MarketPage(
    title: String,
    dark: Boolean,
    action: String? = null,
    onAction: (() -> Unit)? = null,
    content: @Composable () -> Unit,
) {
    val page = if (dark) Ink else Color.White
    val ink = if (dark) Color(0xFFD1D4DC) else Ink
    Column(Modifier.fillMaxSize().background(page).statusBarsPadding()) {
        Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(title, color = ink, fontWeight = FontWeight.Bold, fontSize = 22.sp, modifier = Modifier.weight(1f))
            if (action != null && onAction != null) {
                Text(action, color = Blue, fontWeight = FontWeight.Bold, modifier = Modifier.clickable(onClick = onAction))
            }
        }
        Box(Modifier.weight(1f).fillMaxWidth()) { content() }
    }
}

@Composable
private fun SymbolRow(
    symbol: Symbol,
    quote: Quote?,
    selected: Boolean,
    dark: Boolean,
    ink: Color,
    onClick: () -> Unit,
    onRemove: (() -> Unit)?,
) {
    val bg = when {
        selected && dark -> Sheet
        selected -> Color(0xFFF4F6FA)
        else -> Color.Transparent
    }
    Row(
        Modifier.fillMaxWidth().background(bg).clickable(onClick = onClick).padding(horizontal = 16.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Text(symbol.ticker, color = ink, fontWeight = FontWeight.Bold, fontSize = 16.sp)
            Text(symbol.name, color = Muted, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        quote?.spark?.takeIf { it.size > 1 }?.let { spark ->
            Sparkline(spark, quoteColor(quote.changePercent, dark), Modifier.padding(horizontal = 8.dp).size(width = 64.dp, height = 28.dp))
        }
        Column(horizontalAlignment = Alignment.End) {
            Text(
                quote?.let { formatPrice(it.price, symbol.precision) } ?: "—",
                color = quote?.let { quoteColor(it.changePercent, dark) } ?: Muted,
                fontWeight = FontWeight.Bold,
            )
            Text(
                quote?.let { String.format(java.util.Locale.US, "%+.2f%%", it.changePercent) } ?: "",
                color = quote?.let { quoteColor(it.changePercent, dark) } ?: Muted,
                fontSize = 12.sp,
            )
            if (onRemove != null) {
                Text("Remove", color = Muted, fontSize = 11.sp, modifier = Modifier.clickable(onClick = onRemove))
            }
        }
    }
}

@Composable
private fun Sparkline(values: List<Double>, color: Color, modifier: Modifier) {
    Canvas(modifier) {
        val min = values.min()
        val max = values.max()
        val span = (max - min).takeIf { it > 0.0 } ?: 1.0
        val path = Path()
        values.forEachIndexed { index, value ->
            val x = index / (values.size - 1).toFloat() * size.width
            val y = size.height - ((value - min) / span).toFloat() * size.height
            if (index == 0) path.moveTo(x, y) else path.lineTo(x, y)
        }
        drawPath(path, color, style = Stroke(width = 2f, cap = StrokeCap.Round))
    }
}

@Composable
private fun SearchField(value: String, dark: Boolean, onChange: (String) -> Unit, modifier: Modifier, placeholder: String = "Search") {
    val bg = if (dark) Sheet else Color(0xFFF2F3F5)
    val ink = if (dark) Color.White else Ink
    BasicTextField(
        value = value,
        onValueChange = onChange,
        textStyle = TextStyle(color = ink, fontSize = 16.sp),
        cursorBrush = SolidColor(Blue),
        modifier = modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).background(bg).padding(horizontal = 12.dp, vertical = 12.dp),
        decorationBox = { inner ->
            Box {
                if (value.isEmpty()) Text(placeholder, color = Muted)
                inner()
            }
        },
    )
}

@Composable
private fun FilterPill(label: String, selected: Boolean, dark: Boolean, onClick: () -> Unit) {
    val bg = if (selected) Blue else if (dark) Sheet else Color(0xFFF2F3F5)
    val fg = if (selected) Color.White else if (dark) Color(0xFFD1D4DC) else Ink
    Text(
        label,
        color = fg,
        fontWeight = FontWeight.Bold,
        fontSize = 13.sp,
        modifier = Modifier.clip(RoundedCornerShape(16.dp)).background(bg).clickable(onClick = onClick).padding(horizontal = 12.dp, vertical = 6.dp),
    )
}

@Composable
private fun MenuRow(title: String, detail: String, ink: Color, onClick: () -> Unit) {
    Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).clickable(onClick = onClick).padding(horizontal = 12.dp, vertical = 16.dp), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text(title, color = ink, fontWeight = FontWeight.Bold, fontSize = 16.sp)
            Text(detail, color = Muted, fontSize = 13.sp)
        }
    }
}
