package com.forge.charts.ui

import android.Manifest
import android.os.Build
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.viewmodel.compose.viewModel
import com.forge.charts.MarketViewModel
import com.forge.charts.engine.Interval
import com.forge.charts.engine.formatPrice
import com.forge.charts.engine.selectedChartType
import com.forge.charts.engine.selectedInterval
import com.forge.charts.engine.selectedSymbol
import com.forge.charts.notifyAlert
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.platform.LocalContext

private val BarBg = Color(0xFF131722)
private val BarBorder = Color(0xFF2A2E39)
private val Idle = Color(0xFFD1D4DC)
private val Active = Color(0xFF2962FF)

private enum class Panel { WATCHLIST, ALERTS }

private enum class Drawer { MENU, MORE, DRAW, INDICATORS, TYPE, ALERT }

private val QuickIntervals = listOf(
    Interval.M1,
    Interval.M5,
    Interval.M15,
    Interval.M30,
    Interval.H1,
    Interval.H4,
    Interval.D1,
    Interval.W1,
)

/**
 * Phone shell copied from the web app: Faraz top bar, full-bleed chart,
 * price + draw/indicators/more, then Watchlist / Chart / Alerts / Menu.
 */
@Composable
fun ForgeApp(viewModel: MarketViewModel = viewModel()) {
    val context = LocalContext.current
    val state = viewModel.state
    val saved = state.saved
    val dark = saved.dark
    val symbol = saved.selectedSymbol()
    val interval = saved.selectedInterval()
    val quote = state.header ?: state.quotes[symbol.ticker]
    val activeAlerts = saved.alerts.count { it.active }
    var panel by remember { mutableStateOf<Panel?>(null) }
    var drawer by remember { mutableStateOf<Drawer?>(null) }
    var searching by remember { mutableStateOf(false) }
    var tool by remember { mutableStateOf(DrawTool.PAN) }
    var followToken by remember { mutableIntStateOf(0) }
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { }

    val view = LocalView.current
    if (!view.isInEditMode) {
        SideEffect {
            val activity = view.context as ComponentActivity
            val bar = android.graphics.Color.parseColor("#131722")
            activity.enableEdgeToEdge(
                statusBarStyle = if (dark) {
                    SystemBarStyle.dark(bar)
                } else {
                    SystemBarStyle.light(android.graphics.Color.WHITE, bar)
                },
                navigationBarStyle = SystemBarStyle.dark(bar),
            )
        }
    }

    LaunchedEffect(viewModel) {
        viewModel.alertEvents.collect { notifyAlert(context, it) }
    }

    BackHandler(enabled = searching || drawer != null || panel != null || tool != DrawTool.PAN) {
        when {
            searching -> searching = false
            drawer != null -> drawer = null
            panel != null -> panel = null
            else -> tool = DrawTool.PAN
        }
    }

    val page = if (dark) Ink else Color.White
    Box(Modifier.fillMaxSize().background(page)) {
        Column(Modifier.fillMaxSize().background(if (dark) BarBg else Color.White).statusBarsPadding()) {
            PwaTopBar(
                label = symbol.ticker,
                interval = interval,
                dark = dark,
                onProfile = { drawer = Drawer.MENU },
                onSearch = { searching = true },
                onInterval = { viewModel.setInterval(it) },
            )
            Box(Modifier.weight(1f).fillMaxWidth().background(page)) {
                ChartScreen(viewModel, tool, followToken, Modifier.fillMaxSize())
                when (panel) {
                    Panel.WATCHLIST -> WatchlistPanel(viewModel, onClose = { panel = null }, onSearch = { searching = true })
                    Panel.ALERTS -> AlertsPanel(
                        viewModel,
                        onClose = { panel = null },
                        onCreate = { drawer = Drawer.ALERT },
                    )
                    null -> Unit
                }
            }
            PwaToolRow(
                price = quote?.let { formatPrice(it.price, symbol.precision) },
                change = quote?.changePercent,
                drawActive = tool != DrawTool.PAN || drawer == Drawer.DRAW,
                indicatorsActive = drawer == Drawer.INDICATORS,
                moreActive = drawer == Drawer.MORE,
                onDraw = { drawer = Drawer.DRAW },
                onIndicators = { drawer = Drawer.INDICATORS },
                onMore = { drawer = Drawer.MORE },
            )
            PwaTabs(
                panel = panel,
                menuOpen = drawer == Drawer.MENU,
                alertCount = activeAlerts,
                onWatchlist = { panel = if (panel == Panel.WATCHLIST) null else Panel.WATCHLIST },
                onChart = { panel = null },
                onAlerts = { panel = if (panel == Panel.ALERTS) null else Panel.ALERTS },
                onMenu = { drawer = if (drawer == Drawer.MENU) null else Drawer.MENU },
            )
        }

        if (searching) {
            SymbolSearch(viewModel) { searching = false }
        }

        drawer?.let { which ->
            ForgeSheet(onDismiss = { drawer = null }) {
                when (which) {
                    Drawer.MENU -> MenuDrawer(
                        onTheme = {
                            viewModel.setDark(!dark)
                            drawer = null
                        },
                        onAlert = { drawer = Drawer.ALERT },
                        onChartSettings = { drawer = Drawer.TYPE },
                        onDismiss = { drawer = null },
                    )
                    Drawer.MORE -> MoreDrawer(
                        onAlert = { drawer = Drawer.ALERT },
                        onCompare = {
                            drawer = null
                            searching = true
                        },
                        onUndo = {
                            viewModel.undoDrawing()
                            drawer = null
                        },
                        onClear = {
                            viewModel.clearDrawings()
                            drawer = null
                        },
                        onSettings = { drawer = Drawer.TYPE },
                        onRealtime = {
                            followToken++
                            drawer = null
                        },
                        onDismiss = { drawer = null },
                    )
                    Drawer.DRAW -> DrawPicker(tool) {
                        tool = it
                        drawer = null
                    }
                    Drawer.INDICATORS -> IndicatorPicker(
                        saved.showVolume,
                        saved.showSma,
                        saved.showEma,
                        saved.showBollinger,
                        viewModel,
                    )
                    Drawer.TYPE -> TypePicker(saved.selectedChartType()) {
                        viewModel.setChartType(it)
                        drawer = null
                    }
                    Drawer.ALERT -> AlertComposer(
                        price = quote?.price ?: state.bars.lastOrNull()?.close ?: 0.0,
                        precision = symbol.precision,
                        onSave = { price, above ->
                            if (Build.VERSION.SDK_INT >= 33) permission.launch(Manifest.permission.POST_NOTIFICATIONS)
                            viewModel.addAlert(price, above)
                            drawer = null
                        },
                    )
                }
            }
        }
    }
}

@Composable
private fun PwaTopBar(
    label: String,
    interval: Interval,
    dark: Boolean,
    onProfile: () -> Unit,
    onSearch: () -> Unit,
    onInterval: (Interval) -> Unit,
) {
    val text = if (dark) Idle else Ink
    val muted = if (dark) Muted else Color(0xFF6A6D78)
    val pill = if (dark) Color(0x29787B86) else Color(0x1F787B86)
    val activeBg = if (dark) Color(0x382962FF) else Color(0x242962FF)
    val border = if (dark) BarBorder else Color(0x38787B86)
    val shown = if (label.length > 12) label.take(11) + "…" else label
    Column(Modifier.fillMaxWidth().background(if (dark) BarBg else Color.White)) {
    Row(
        Modifier.fillMaxWidth().height(44.dp).padding(horizontal = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(
            Modifier.size(32.dp).clip(CircleShape).background(pill).clickable(onClick = onProfile),
            contentAlignment = Alignment.Center,
        ) {
            ForgeGlyph(ForgeIcon.PERSON, text, Modifier.size(18.dp))
        }
        Row(
            Modifier.padding(start = 6.dp).height(32.dp).widthIn(min = 72.dp, max = 168.dp)
                .clip(CircleShape).background(pill).clickable(onClick = onSearch).padding(horizontal = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            ForgeGlyph(ForgeIcon.SEARCH, text.copy(alpha = 0.72f), Modifier.size(15.dp))
            Text(
                shown,
                color = text,
                fontWeight = FontWeight.Bold,
                fontSize = 13.sp,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.padding(start = 6.dp),
            )
        }
        Box(
            Modifier.padding(start = 2.dp).size(30.dp).clip(CircleShape).clickable(onClick = onSearch),
            contentAlignment = Alignment.Center,
        ) {
            ForgeGlyph(ForgeIcon.PLUS, muted, Modifier.size(18.dp))
        }
        Row(
            Modifier.weight(1f).horizontalScroll(rememberScrollState()).padding(start = 2.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            QuickIntervals.forEach { item ->
                val on = item == interval
                Text(
                    item.label,
                    color = if (on) Active else text,
                    fontWeight = FontWeight.Bold,
                    fontSize = 13.sp,
                    modifier = Modifier.padding(horizontal = 2.dp).clip(RoundedCornerShape(8.dp))
                        .background(if (on) activeBg else Color.Transparent)
                        .clickable { onInterval(item) }
                        .padding(horizontal = 8.dp, vertical = 6.dp),
                )
            }
        }
    }
    Box(Modifier.fillMaxWidth().height(1.dp).background(border))
    }
}

@Composable
private fun PwaToolRow(
    price: String?,
    change: Double?,
    drawActive: Boolean,
    indicatorsActive: Boolean,
    moreActive: Boolean,
    onDraw: () -> Unit,
    onIndicators: () -> Unit,
    onMore: () -> Unit,
) {
    val changeColor = when {
        change == null -> Muted
        change > 0.0 -> Color(0xFF26A69A)
        change < 0.0 -> Color(0xFFEF5350)
        else -> Muted
    }
    Row(
        Modifier.fillMaxWidth().height(44.dp).background(BarBg)
            .padding(horizontal = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (price != null) {
            Text(
                price,
                color = changeColor,
                fontWeight = FontWeight.Bold,
                fontSize = 12.sp,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f).padding(start = 8.dp),
            )
        } else {
            Box(Modifier.weight(1f))
        }
        ToolIcon(ForgeIcon.DRAW, drawActive, onDraw)
        ToolIcon(ForgeIcon.INDICATORS, indicatorsActive, onIndicators)
        ToolIcon(ForgeIcon.MORE, moreActive, onMore)
    }
    Box(Modifier.fillMaxWidth().height(1.dp).background(BarBorder))
}

@Composable
private fun ToolIcon(icon: ForgeIcon, active: Boolean, onClick: () -> Unit) {
    Box(
        Modifier.size(width = 44.dp, height = 36.dp).clip(RoundedCornerShape(8.dp)).clickable(onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        ForgeGlyph(icon, if (active) Active else Idle, Modifier.size(22.dp))
    }
}

@Composable
private fun PwaTabs(
    panel: Panel?,
    menuOpen: Boolean,
    alertCount: Int,
    onWatchlist: () -> Unit,
    onChart: () -> Unit,
    onAlerts: () -> Unit,
    onMenu: () -> Unit,
) {
    val chartOn = panel == null && !menuOpen
    Row(
        Modifier.fillMaxWidth().background(BarBg).navigationBarsPadding().height(52.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        TabButton("Watchlist", ForgeIcon.WATCHLIST, panel == Panel.WATCHLIST, onWatchlist, Modifier.weight(1f))
        TabButton("Chart", ForgeIcon.CHART, chartOn, onChart, Modifier.weight(1f))
        TabButton("Alerts", ForgeIcon.ALERTS, panel == Panel.ALERTS, onAlerts, Modifier.weight(1f), alertCount)
        TabButton("Menu", ForgeIcon.MENU, menuOpen, onMenu, Modifier.weight(1f))
    }
}

@Composable
private fun TabButton(
    label: String,
    icon: ForgeIcon,
    active: Boolean,
    onClick: () -> Unit,
    modifier: Modifier,
    badge: Int = 0,
) {
    val color = if (active) Active else Idle
    Column(
        modifier.clickable(onClick = onClick).padding(top = 4.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Box {
            ForgeGlyph(icon, color, Modifier.size(24.dp))
            if (badge > 0) {
                Text(
                    if (badge > 9) "9+" else badge.toString(),
                    color = Color.White,
                    fontSize = 9.sp,
                    fontWeight = FontWeight.Bold,
                    modifier = Modifier.align(Alignment.TopEnd).padding(start = 14.dp)
                        .clip(CircleShape).background(Down).padding(horizontal = 3.dp),
                )
            }
        }
        Text(
            label,
            color = color,
            fontSize = 10.sp,
            fontWeight = if (active) FontWeight.Bold else FontWeight.SemiBold,
            maxLines = 1,
        )
    }
}

@Composable
private fun MenuDrawer(
    onTheme: () -> Unit,
    onAlert: () -> Unit,
    onChartSettings: () -> Unit,
    onDismiss: () -> Unit,
) {
    Column(Modifier.padding(horizontal = 12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        listOf(
            "Theme" to onTheme,
            "Create alert" to onAlert,
            "Pine Editor" to onDismiss,
            "Chart settings" to onChartSettings,
            "Account / profile" to onDismiss,
        ).forEach { (label, action) ->
            DrawerRow(label, action)
        }
    }
}

@Composable
private fun MoreDrawer(
    onAlert: () -> Unit,
    onCompare: () -> Unit,
    onUndo: () -> Unit,
    onSettings: () -> Unit,
    onRealtime: () -> Unit,
    onClear: () -> Unit,
    onDismiss: () -> Unit,
) {
    val dismiss = onDismiss
    val actions = listOf(
        "Alert" to onAlert,
        "Compare" to onCompare,
        "Object tree" to dismiss,
        "Undo" to onUndo,
        "Redo" to dismiss,
        "Snapshot" to dismiss,
        "Settings" to onSettings,
        "Replay" to onRealtime,
    )
    Column(Modifier.padding(horizontal = 12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        actions.chunked(3).forEach { row ->
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                row.forEach { (label, action) ->
                    Box(
                        Modifier.weight(1f).clip(RoundedCornerShape(8.dp)).background(Raised)
                            .clickable(onClick = action).padding(vertical = 14.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        Text(label, color = Idle, fontWeight = FontWeight.SemiBold, fontSize = 13.sp)
                    }
                }
                repeat(3 - row.size) { Box(Modifier.weight(1f)) }
            }
        }
        DrawerRow("Clear drawings", onClear)
    }
}

@Composable
private fun DrawerRow(label: String, onClick: () -> Unit) {
    Text(
        label,
        color = Color.White,
        fontWeight = FontWeight.SemiBold,
        fontSize = 15.sp,
        modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(8.dp)).clickable(onClick = onClick)
            .padding(horizontal = 12.dp, vertical = 12.dp),
    )
}
