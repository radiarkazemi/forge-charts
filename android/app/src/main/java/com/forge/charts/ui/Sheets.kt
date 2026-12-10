package com.forge.charts.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.Switch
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
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.forge.charts.MarketViewModel
import com.forge.charts.engine.ChartType
import com.forge.charts.engine.Interval
import com.forge.charts.engine.formatPrice

@Composable
fun ForgeSheet(onDismiss: () -> Unit, content: @Composable ColumnScope.() -> Unit) {
    val sheetClicks = remember { MutableInteractionSource() }
    Box(Modifier.fillMaxSize().background(Color.Black.copy(alpha = 0.45f)).clickable(onClick = onDismiss)) {
        Column(
            Modifier.align(Alignment.BottomCenter).fillMaxWidth().clip(RoundedCornerShape(topStart = 16.dp, topEnd = 16.dp))
                .background(Sheet).navigationBarsPadding()
                .clickable(interactionSource = sheetClicks, indication = null) {}.padding(bottom = 12.dp),
        ) {
            Box(Modifier.padding(top = 8.dp, bottom = 12.dp).align(Alignment.CenterHorizontally).fillMaxWidth(0.12f).height(4.dp).clip(RoundedCornerShape(2.dp)).background(Color(0xFF434651)))
            content()
        }
    }
}

@Composable
fun IntervalPicker(selected: Interval, onPick: (Interval) -> Unit) {
    SheetGrid(Interval.entries, selected, { it.label }, onPick)
}

@Composable
fun TypePicker(selected: ChartType, onPick: (ChartType) -> Unit) {
    SheetGrid(ChartType.entries, selected, { it.label }, onPick)
}

@Composable
private fun <T> SheetGrid(items: List<T>, selected: T, label: (T) -> String, onPick: (T) -> Unit) {
    Column(Modifier.padding(horizontal = 12.dp), verticalArrangement = androidx.compose.foundation.layout.Arrangement.spacedBy(8.dp)) {
        items.chunked(3).forEach { row ->
            Row(horizontalArrangement = androidx.compose.foundation.layout.Arrangement.spacedBy(8.dp)) {
                row.forEach { item ->
                    val on = item == selected
                    Box(
                        Modifier.weight(1f).clip(RoundedCornerShape(8.dp)).background(if (on) Blue else Raised).clickable { onPick(item) }.padding(vertical = 14.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        Text(label(item), color = Color.White, fontWeight = FontWeight.Bold, fontSize = 14.sp)
                    }
                }
                repeat(3 - row.size) { Spacer(Modifier.weight(1f)) }
            }
        }
    }
}

@Composable
fun DrawPicker(selected: DrawTool, onPick: (DrawTool) -> Unit) {
    val items = listOf(
        DrawTool.PAN to "Cursor",
        DrawTool.HLINE to "Horizontal",
        DrawTool.TREND to "Trend line",
        DrawTool.ERASE to "Eraser",
    )
    Column(Modifier.padding(horizontal = 12.dp)) {
        items.chunked(2).forEach { row ->
            Row(Modifier.padding(bottom = 8.dp), horizontalArrangement = androidx.compose.foundation.layout.Arrangement.spacedBy(8.dp)) {
                row.forEach { (tool, name) ->
                    val on = tool == selected
                    Box(
                        Modifier.weight(1f).clip(RoundedCornerShape(8.dp)).background(if (on) Blue else Raised).clickable { onPick(tool) }.padding(vertical = 16.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        Text(name, color = Color.White, fontWeight = FontWeight.Bold)
                    }
                }
            }
        }
    }
}

@Composable
fun IndicatorPicker(volume: Boolean, sma: Boolean, ema: Boolean, bollinger: Boolean, viewModel: MarketViewModel) {
    Column(Modifier.padding(horizontal = 8.dp)) {
        ToggleRow("Volume", volume, viewModel::setVolume)
        ToggleRow("SMA 20", sma, viewModel::setSma)
        ToggleRow("EMA 21", ema, viewModel::setEma)
        ToggleRow("Bollinger 20", bollinger, viewModel::setBollinger)
    }
}

@Composable
private fun ToggleRow(label: String, checked: Boolean, onChange: (Boolean) -> Unit) {
    Row(Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(label, color = Color.White, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
        Switch(checked = checked, onCheckedChange = onChange)
    }
}

@Composable
fun MoreActions(onAlert: () -> Unit, onRealtime: () -> Unit, onUndo: () -> Unit, onClear: () -> Unit) {
    Column(Modifier.padding(horizontal = 12.dp)) {
        listOf(
            "Create alert" to onAlert,
            "Jump to latest bar" to onRealtime,
            "Undo drawing" to onUndo,
            "Clear drawings" to onClear,
        ).forEach { (label, action) ->
            Text(
                label,
                color = Color.White,
                fontWeight = FontWeight.SemiBold,
                fontSize = 16.sp,
                modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(8.dp)).clickable(onClick = action).padding(horizontal = 12.dp, vertical = 14.dp),
            )
        }
    }
}

@Composable
fun AlertComposer(price: Double, precision: Int, onSave: (Double, Boolean) -> Unit) {
    var text by remember(price) { mutableStateOf(formatPrice(price, precision)) }
    var above by remember { mutableStateOf(false) }
    Column(Modifier.padding(horizontal = 16.dp)) {
        Text("Price", color = Muted, fontSize = 12.sp)
        BasicTextField(
            value = text,
            onValueChange = { text = it },
            textStyle = androidx.compose.ui.text.TextStyle(color = Color.White, fontSize = 20.sp, fontWeight = FontWeight.Bold),
            cursorBrush = SolidColor(Blue),
            modifier = Modifier.fillMaxWidth().padding(vertical = 8.dp),
        )
        Row(horizontalArrangement = androidx.compose.foundation.layout.Arrangement.spacedBy(8.dp)) {
            listOf(true to "Crosses above", false to "Crosses below").forEach { (flag, label) ->
                val on = above == flag
                Box(
                    Modifier.weight(1f).clip(RoundedCornerShape(8.dp)).background(if (on) Blue else Raised).clickable { above = flag }.padding(vertical = 12.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(label, color = Color.White, fontWeight = FontWeight.Bold, fontSize = 13.sp)
                }
            }
        }
        Spacer(Modifier.height(12.dp))
        Box(
            Modifier.fillMaxWidth().clip(RoundedCornerShape(8.dp)).background(Blue).clickable {
                text.replace(",", "").toDoubleOrNull()?.let { onSave(it, above) }
            }.padding(vertical = 14.dp),
            contentAlignment = Alignment.Center,
        ) {
            Text("Save alert", color = Color.White, fontWeight = FontWeight.Bold)
        }
    }
}
