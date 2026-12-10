package com.forge.charts.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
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
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.forge.charts.MarketViewModel
import com.forge.charts.engine.Symbol
import com.forge.charts.engine.SymbolType
import com.forge.charts.engine.Symbols
import com.forge.charts.engine.formatPrice

private val AvatarColors = listOf(
    Color(0xFF7E57C2),
    Color(0xFF5C6BC0),
    Color(0xFF26A69A),
    Color(0xFFEF6C00),
    Color(0xFFEC407A),
    Color(0xFF42A5F5),
)

/** Watchlist floating over the chart, same role as the web side panel. */
@Composable
fun WatchlistPanel(viewModel: MarketViewModel, onClose: () -> Unit, onSearch: () -> Unit) {
    val state = viewModel.state
    val dark = state.saved.dark
    val ink = if (dark) Color(0xFFD1D4DC) else Ink
    val page = if (dark) Sheet else Color(0xFFF8F9FD)
    val border = if (dark) Raised else Color(0xFFE0E3EB)
    var query by remember { mutableStateOf("") }
    val matches = if (query.isBlank()) emptyList() else Symbols.search(query).filter { it.ticker !in state.saved.watchlist }
    Column(Modifier.fillMaxSize().background(page)) {
        PanelHeader("Watchlist", ink, border, onClose)
        SearchField(query, dark, { query = it }, Modifier.padding(12.dp), "Add symbol…")
        if (matches.isNotEmpty()) {
            LazyColumn(Modifier.height(160.dp)) {
                items(matches, key = { it.ticker }) { symbol ->
                    Text(
                        "${symbol.ticker}  ·  ${symbol.name}",
                        color = ink,
                        fontWeight = FontWeight.SemiBold,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.fillMaxWidth().clickable {
                            viewModel.addWatch(symbol.ticker)
                            query = ""
                        }.padding(horizontal = 16.dp, vertical = 10.dp),
                    )
                }
            }
        }
        if (state.saved.watchlist.isEmpty()) {
            Text("Your watchlist is empty", color = ink, fontWeight = FontWeight.Bold, modifier = Modifier.padding(16.dp))
            Text("Search above to add symbols.", color = Muted, modifier = Modifier.padding(horizontal = 16.dp))
        } else {
            LazyColumn(Modifier.weight(1f)) {
                items(state.saved.watchlist, key = { it }) { ticker ->
                    val symbol = Symbols.find(ticker) ?: return@items
                    val quote = state.quotes[ticker]
                    val selected = ticker == state.saved.ticker
                    Row(
                        Modifier.fillMaxWidth()
                            .background(if (selected) border.copy(alpha = 0.45f) else Color.Transparent)
                            .clickable {
                                viewModel.select(ticker)
                                onClose()
                            }
                            .padding(horizontal = 12.dp, vertical = 10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(Modifier.weight(1f)) {
                            Text(symbol.ticker, color = ink, fontWeight = FontWeight.Bold, fontSize = 14.sp)
                            Text(typeLabel(symbol.type), color = Muted, fontSize = 12.sp)
                        }
                        Column(horizontalAlignment = Alignment.End) {
                            Text(
                                quote?.let { formatPrice(it.price, symbol.precision) } ?: "—",
                                color = ink,
                                fontWeight = FontWeight.SemiBold,
                                fontSize = 14.sp,
                            )
                            Text(
                                quote?.let { String.format(java.util.Locale.US, "%+.2f%%", it.changePercent) } ?: "",
                                color = quote?.let { quoteColor(it.changePercent, dark) } ?: Muted,
                                fontSize = 12.sp,
                            )
                        }
                        Text(
                            "×",
                            color = Muted,
                            fontSize = 18.sp,
                            modifier = Modifier.padding(start = 10.dp).clickable { viewModel.removeWatch(ticker) },
                        )
                    }
                }
            }
        }
        Text(
            "Search all symbols",
            color = Blue,
            fontWeight = FontWeight.Bold,
            modifier = Modifier.clickable(onClick = onSearch).padding(16.dp),
        )
    }
}

/** Alerts floating over the chart. */
@Composable
fun AlertsPanel(viewModel: MarketViewModel, onClose: () -> Unit, onCreate: () -> Unit) {
    val state = viewModel.state
    val dark = state.saved.dark
    val ink = if (dark) Color(0xFFD1D4DC) else Ink
    val page = if (dark) Sheet else Color(0xFFF8F9FD)
    val border = if (dark) Raised else Color(0xFFE0E3EB)
    val active = state.saved.alerts.filter { it.active }
    val triggered = state.saved.alerts.filter { !it.active }
    Column(Modifier.fillMaxSize().background(page)) {
        PanelHeader("Alerts", ink, border, onClose) {
            Text("+", color = Blue, fontWeight = FontWeight.Bold, fontSize = 22.sp, modifier = Modifier.clickable(onClick = onCreate).padding(horizontal = 8.dp))
        }
        if (state.saved.alerts.isEmpty()) {
            Text("No alerts yet", color = ink, fontWeight = FontWeight.Bold, modifier = Modifier.padding(16.dp))
            Text(
                "Get notified when a symbol crosses a price level.",
                color = Muted,
                modifier = Modifier.padding(horizontal = 16.dp),
            )
            Text(
                "Create alert",
                color = Color.White,
                fontWeight = FontWeight.Bold,
                modifier = Modifier.padding(16.dp).clip(RoundedCornerShape(8.dp)).background(Blue)
                    .clickable(onClick = onCreate).padding(horizontal = 14.dp, vertical = 8.dp),
            )
        } else {
            LazyColumn(Modifier.weight(1f)) {
                if (active.isNotEmpty()) {
                    item { SectionLabel("Active", active.size, ink) }
                    items(active, key = { it.id }) { alert ->
                        AlertRow(alert.ticker, alert.price, alert.above, true, ink) {
                            viewModel.select(alert.ticker)
                            onClose()
                        }
                    }
                }
                if (triggered.isNotEmpty()) {
                    item { SectionLabel("Triggered", triggered.size, ink) }
                    items(triggered, key = { it.id }) { alert ->
                        AlertRow(alert.ticker, alert.price, alert.above, false, ink) { viewModel.removeAlert(alert.id) }
                    }
                }
            }
        }
    }
}

/** Faraz-style symbol picker used by the web app. */
@Composable
fun SymbolSearch(viewModel: MarketViewModel, onClose: () -> Unit) {
    val dark = viewModel.state.saved.dark
    val bg = if (dark) Sheet else Color.White
    val fg = if (dark) Color(0xFFD1D4DC) else Ink
    val chipIdle = if (dark) Color(0x1F787B86) else Color(0xFFF0F3FA)
    val chipActiveBg = if (dark) Color(0x332962FF) else Color(0x1F2962FF)
    val chipActiveFg = if (dark) Color(0xFF8AB4FF) else Blue
    var query by remember { mutableStateOf("") }
    var type by remember { mutableStateOf<SymbolType?>(null) }
    val results = Symbols.search(query, type)
    Box(Modifier.fillMaxSize().background(Color.Black.copy(alpha = 0.55f)).clickable(onClick = onClose)) {
        Column(
            Modifier.padding(16.dp).fillMaxSize().clip(RoundedCornerShape(16.dp)).background(bg)
                .clickable(remember { MutableInteractionSource() }, null) {},
        ) {
            Row(Modifier.fillMaxWidth().padding(start = 8.dp, end = 12.dp, top = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.size(36.dp).clickable(onClick = onClose), contentAlignment = Alignment.Center) {
                    ForgeGlyph(ForgeIcon.CLOSE, Muted, Modifier.size(18.dp))
                }
                Text("Select symbol", color = fg, fontWeight = FontWeight.Bold, fontSize = 17.sp, textAlign = TextAlign.Center, modifier = Modifier.weight(1f))
                Box(
                    Modifier.size(34.dp).clip(CircleShape).background(Color.Transparent),
                    contentAlignment = Alignment.Center,
                ) {
                    Box(
                        Modifier.size(34.dp).clip(CircleShape),
                        contentAlignment = Alignment.Center,
                    ) {
                        ForgeGlyph(ForgeIcon.SEARCH, chipActiveFg, Modifier.size(18.dp))
                    }
                }
            }
            SearchField(query, dark, { query = it }, Modifier.padding(horizontal = 16.dp, vertical = 8.dp), "Search symbol by name")
            Row(
                Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 16.dp),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                FilterChip("All", type == null, chipIdle, chipActiveBg, chipActiveFg, fg) { type = null }
                FilterChip("Forex", type == SymbolType.FOREX, chipIdle, chipActiveBg, chipActiveFg, fg) { type = SymbolType.FOREX }
                FilterChip("Crypto", type == SymbolType.CRYPTO, chipIdle, chipActiveBg, chipActiveFg, fg) { type = SymbolType.CRYPTO }
                FilterChip("Commodities", type == SymbolType.COMMODITY, chipIdle, chipActiveBg, chipActiveFg, fg) { type = SymbolType.COMMODITY }
                FilterChip("Indices", type == SymbolType.INDEX, chipIdle, chipActiveBg, chipActiveFg, fg) { type = SymbolType.INDEX }
                FilterChip("Stocks", type == SymbolType.STOCK, chipIdle, chipActiveBg, chipActiveFg, fg) { type = SymbolType.STOCK }
            }
            Text(
                "${results.size} symbols",
                color = Muted,
                fontSize = 12.sp,
                modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
            )
            LazyColumn(Modifier.weight(1f)) {
                items(results, key = { it.ticker }) { symbol ->
                    SymbolPickRow(symbol, fg) {
                        viewModel.addWatch(symbol.ticker)
                        viewModel.select(symbol.ticker)
                        onClose()
                    }
                }
            }
        }
    }
}

@Composable
private fun PanelHeader(
    title: String,
    ink: Color,
    border: Color,
    onClose: () -> Unit,
    actions: @Composable () -> Unit = {},
) {
    Row(
        Modifier.fillMaxWidth().height(44.dp).background(Color.Transparent).padding(horizontal = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(title, color = ink, fontWeight = FontWeight.Bold, fontSize = 14.sp, modifier = Modifier.weight(1f))
        actions()
        Box(Modifier.size(32.dp).clickable(onClick = onClose), contentAlignment = Alignment.Center) {
            ForgeGlyph(ForgeIcon.CLOSE, ink, Modifier.size(16.dp))
        }
    }
    Box(Modifier.fillMaxWidth().height(1.dp).background(border))
}

@Composable
private fun SectionLabel(label: String, count: Int, ink: Color) {
    Row(Modifier.padding(horizontal = 16.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(label.uppercase(), color = Muted, fontSize = 11.sp, fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f))
        Text(count.toString(), color = ink, fontSize = 12.sp, modifier = Modifier.clip(RoundedCornerShape(8.dp)).padding(horizontal = 6.dp))
    }
}

@Composable
private fun AlertRow(ticker: String, price: Double, above: Boolean, active: Boolean, ink: Color, onClick: () -> Unit) {
    val precision = Symbols.find(ticker)?.precision ?: 2
    Column(Modifier.fillMaxWidth().clickable(onClick = onClick).padding(horizontal = 16.dp, vertical = 10.dp)) {
        Text(ticker, color = ink, fontWeight = FontWeight.Bold, fontSize = 14.sp)
        Text(
            "${if (above) "crosses above" else "crosses below"} ${formatPrice(price, precision)}",
            color = Muted,
            fontSize = 12.sp,
        )
        if (!active) Text("Triggered", color = Muted, fontSize = 11.sp)
    }
}

@Composable
private fun SymbolPickRow(symbol: Symbol, fg: Color, onClick: () -> Unit) {
    val (letters, color) = avatarFor(symbol)
    Row(
        Modifier.fillMaxWidth().clickable(onClick = onClick).padding(horizontal = 16.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.size(36.dp).clip(CircleShape).background(color), contentAlignment = Alignment.Center) {
            Text(letters, color = Color.White, fontWeight = FontWeight.Bold, fontSize = 12.sp)
        }
        Column(Modifier.padding(start = 12.dp).weight(1f)) {
            Text(symbol.ticker, color = fg, fontWeight = FontWeight.Bold, fontSize = 15.sp, maxLines = 1)
            Text("${symbol.name} · ${typeLabel(symbol.type)}", color = Muted, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}

@Composable
private fun FilterChip(
    label: String,
    selected: Boolean,
    idle: Color,
    activeBg: Color,
    activeFg: Color,
    fg: Color,
    onClick: () -> Unit,
) {
    Text(
        label,
        color = if (selected) activeFg else fg,
        fontWeight = FontWeight.SemiBold,
        fontSize = 12.5.sp,
        modifier = Modifier.clip(CircleShape)
            .background(if (selected) activeBg else idle)
            .clickable(onClick = onClick)
            .padding(horizontal = 12.dp, vertical = 6.dp),
    )
}

@Composable
private fun SearchField(value: String, dark: Boolean, onChange: (String) -> Unit, modifier: Modifier, placeholder: String) {
    val bg = if (dark) Color(0x14787B86) else Color(0xFFF7F8FA)
    val ink = if (dark) Color(0xFFD1D4DC) else Ink
    BasicTextField(
        value = value,
        onValueChange = onChange,
        textStyle = TextStyle(color = ink, fontSize = 15.sp),
        cursorBrush = SolidColor(Blue),
        singleLine = true,
        modifier = modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).background(bg).padding(horizontal = 12.dp, vertical = 12.dp),
        decorationBox = { inner ->
            Box {
                if (value.isEmpty()) Text(placeholder, color = Muted, fontSize = 15.sp)
                inner()
            }
        },
    )
}

private fun typeLabel(type: SymbolType): String = when (type) {
    SymbolType.FOREX -> "Forex"
    SymbolType.CRYPTO -> "Crypto"
    SymbolType.COMMODITY -> "Commodity"
    SymbolType.INDEX -> "Index"
    SymbolType.STOCK -> "Stock"
}

private fun avatarFor(symbol: Symbol): Pair<String, Color> {
    val text = when (symbol.type) {
        SymbolType.FOREX -> "FX"
        SymbolType.CRYPTO -> "CR"
        SymbolType.INDEX -> "IX"
        SymbolType.COMMODITY -> symbol.ticker.take(2)
        SymbolType.STOCK -> symbol.ticker.take(2)
    }
    val color = when (symbol.type) {
        SymbolType.FOREX -> Color(0xFFEF6C00)
        SymbolType.CRYPTO -> Color(0xFFF0B90B)
        SymbolType.INDEX -> Color(0xFF42A5F5)
        else -> AvatarColors[(symbol.ticker.first().code + symbol.ticker.getOrElse(1) { 'A' }.code) % AvatarColors.size]
    }
    return text to color
}
