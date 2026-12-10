package com.forge.charts.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.viewmodel.compose.viewModel
import com.forge.charts.MarketViewModel
import com.forge.charts.notifyAlert

private enum class Tab(val label: String, val icon: ForgeIcon) {
    WATCHLIST("Watchlist", ForgeIcon.WATCHLIST),
    CHART("Chart", ForgeIcon.CHART),
    EXPLORE("Explore", ForgeIcon.EXPLORE),
    COMMUNITY("Community", ForgeIcon.COMMUNITY),
    MENU("Menu", ForgeIcon.MENU),
}

@Composable
fun ForgeApp(viewModel: MarketViewModel = viewModel()) {
    val context = LocalContext.current
    var tab by remember { mutableStateOf(Tab.CHART) }
    var alerts by remember { mutableStateOf(false) }
    var searching by remember { mutableStateOf(false) }
    val activeAlerts = viewModel.state.saved.alerts.count { it.active }
    LaunchedEffect(viewModel) {
        viewModel.alertEvents.collect { notifyAlert(context, it) }
    }
    BackHandler(enabled = searching || alerts || tab != Tab.CHART) {
        when {
            searching -> searching = false
            alerts -> alerts = false
            else -> tab = Tab.CHART
        }
    }
    Scaffold(
        containerColor = if (viewModel.state.saved.dark) Ink else Color.White,
        contentWindowInsets = androidx.compose.foundation.layout.WindowInsets(0, 0, 0, 0),
        bottomBar = {
            if (!searching && !alerts) {
                BottomNav(tab, activeAlerts > 0) { tab = it }
            }
        },
    ) { padding ->
        Box(Modifier.padding(padding)) {
            when {
                searching -> SymbolSearch(viewModel) {
                    searching = false
                    tab = Tab.CHART
                }
                alerts -> AlertsScreen(viewModel) { alerts = false }
                else -> when (tab) {
                    Tab.WATCHLIST -> WatchlistScreen(viewModel, onOpenChart = { tab = Tab.CHART }, onSearch = { searching = true })
                    Tab.CHART -> ChartScreen(viewModel) { searching = true }
                    Tab.EXPLORE -> ExploreScreen(viewModel) { tab = Tab.CHART }
                    Tab.COMMUNITY -> CommunityScreen(viewModel)
                    Tab.MENU -> MenuScreen(viewModel) { alerts = true }
                }
            }
        }
    }
}

@Composable
private fun BottomNav(selected: Tab, badge: Boolean, onSelect: (Tab) -> Unit) {
    Row(Modifier.fillMaxWidth().background(Color.Black).navigationBarsPadding()) {
        Tab.entries.forEach { tab ->
            val on = tab == selected
            Column(
                Modifier.weight(1f).clickable { onSelect(tab) }.padding(top = 8.dp, bottom = 10.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Box {
                    ForgeGlyph(tab.icon, if (on) Color.White else Color(0xFF8E8E93), Modifier.size(24.dp))
                    if (tab == Tab.MENU && badge) {
                        Box(Modifier.align(Alignment.TopEnd).size(8.dp).background(Down, androidx.compose.foundation.shape.CircleShape))
                    }
                }
                Text(
                    tab.label,
                    color = if (on) Color.White else Color(0xFF8E8E93),
                    fontSize = 10.sp,
                    fontWeight = if (on) FontWeight.Bold else FontWeight.Medium,
                    modifier = Modifier.padding(top = 2.dp),
                )
            }
        }
    }
}
