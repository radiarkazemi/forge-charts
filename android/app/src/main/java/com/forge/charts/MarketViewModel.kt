package com.forge.charts

import android.app.Application
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.forge.charts.data.MarketRepository
import com.forge.charts.data.Prefs
import com.forge.charts.engine.AppState
import com.forge.charts.engine.Bar
import com.forge.charts.engine.ChartType
import com.forge.charts.engine.Idea
import com.forge.charts.engine.Interval
import com.forge.charts.engine.PriceAlert
import com.forge.charts.engine.Quote
import com.forge.charts.engine.Symbols
import com.forge.charts.engine.TrendLine
import com.forge.charts.engine.selectedInterval
import com.forge.charts.engine.selectedSymbol
import java.util.UUID
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

data class UiState(
    val saved: AppState,
    val bars: List<Bar> = emptyList(),
    val header: Quote? = null,
    val quotes: Map<String, Quote> = emptyMap(),
    val loading: Boolean = true,
    val error: String? = null,
)

data class AlertEvent(val alert: PriceAlert, val price: Double)

class MarketViewModel(app: Application) : AndroidViewModel(app) {
    private val prefs = Prefs(app)
    private val repo = MarketRepository()
    private val events = MutableSharedFlow<AlertEvent>(extraBufferCapacity = 8)
    val alertEvents = events.asSharedFlow()

    var state by mutableStateOf(UiState(saved = prefs.load()))
        private set

    private var barToken = 0
    private val seenPrices = HashMap<String, Double>()

    init {
        viewModelScope.launch { refreshBars() }
        viewModelScope.launch { refreshQuotes() }
        viewModelScope.launch {
            while (isActive) {
                delay(5_000)
                refreshBars()
            }
        }
        viewModelScope.launch {
            while (isActive) {
                delay(8_000)
                refreshQuotes()
            }
        }
    }

    fun select(ticker: String) {
        if (!Symbols.all.any { it.ticker == ticker } || ticker == state.saved.ticker) return
        barToken++
        state = state.copy(
            saved = state.saved.copy(ticker = ticker).also(prefs::save),
            bars = emptyList(),
            header = null,
            loading = true,
            error = null,
        )
        viewModelScope.launch { refreshBars() }
    }

    fun setInterval(interval: Interval) {
        if (interval.name == state.saved.interval) return
        barToken++
        state = state.copy(
            saved = state.saved.copy(interval = interval.name).also(prefs::save),
            bars = emptyList(),
            loading = true,
            error = null,
        )
        viewModelScope.launch { refreshBars() }
    }

    fun setChartType(type: ChartType) = update(state.saved.copy(chartType = type.name))

    fun setDark(dark: Boolean) = update(state.saved.copy(dark = dark))

    fun setVolume(show: Boolean) = update(state.saved.copy(showVolume = show))

    fun setSma(show: Boolean) = update(state.saved.copy(showSma = show))

    fun setEma(show: Boolean) = update(state.saved.copy(showEma = show))

    fun setBollinger(show: Boolean) = update(state.saved.copy(showBollinger = show))

    fun addWatch(ticker: String) {
        if (ticker in state.saved.watchlist || Symbols.find(ticker) == null) return
        update(state.saved.copy(watchlist = state.saved.watchlist + ticker))
        viewModelScope.launch { refreshQuotes() }
    }

    fun removeWatch(ticker: String) {
        update(state.saved.copy(watchlist = state.saved.watchlist.filter { it != ticker }))
    }

    fun addHLine(price: Double) {
        val ticker = state.saved.ticker
        val lines = state.saved.hLines[ticker].orEmpty()
        update(state.saved.copy(hLines = state.saved.hLines + (ticker to (lines + price))))
    }

    fun removeHLine(index: Int) {
        val ticker = state.saved.ticker
        val lines = state.saved.hLines[ticker].orEmpty().filterIndexed { i, _ -> i != index }
        update(state.saved.copy(hLines = state.saved.hLines + (ticker to lines)))
    }

    fun addTrend(line: TrendLine) {
        val ticker = state.saved.ticker
        val lines = state.saved.trends[ticker].orEmpty()
        update(state.saved.copy(trends = state.saved.trends + (ticker to (lines + line))))
    }

    fun removeTrend(index: Int) {
        val ticker = state.saved.ticker
        val lines = state.saved.trends[ticker].orEmpty().filterIndexed { i, _ -> i != index }
        update(state.saved.copy(trends = state.saved.trends + (ticker to lines)))
    }

    fun undoDrawing() {
        val ticker = state.saved.ticker
        val trends = state.saved.trends[ticker].orEmpty()
        if (trends.isNotEmpty()) {
            update(state.saved.copy(trends = state.saved.trends + (ticker to trends.dropLast(1))))
            return
        }
        val lines = state.saved.hLines[ticker].orEmpty()
        if (lines.isNotEmpty()) {
            update(state.saved.copy(hLines = state.saved.hLines + (ticker to lines.dropLast(1))))
        }
    }

    fun clearDrawings() {
        val ticker = state.saved.ticker
        update(
            state.saved.copy(
                hLines = state.saved.hLines - ticker,
                trends = state.saved.trends - ticker,
            ),
        )
    }

    fun addAlert(price: Double, above: Boolean) {
        val alert = PriceAlert(
            id = UUID.randomUUID().toString(),
            ticker = state.saved.ticker,
            price = price,
            above = above,
            createdAt = System.currentTimeMillis(),
        )
        update(state.saved.copy(alerts = state.saved.alerts + alert))
    }

    fun removeAlert(id: String) {
        update(state.saved.copy(alerts = state.saved.alerts.filter { it.id != id }))
    }

    fun addIdea(bias: String, note: String) {
        val price = state.header?.price ?: state.quotes[state.saved.ticker]?.price ?: state.bars.lastOrNull()?.close ?: return
        val idea = Idea(
            id = UUID.randomUUID().toString(),
            ticker = state.saved.ticker,
            bias = bias,
            note = note.trim(),
            price = price,
            createdAt = System.currentTimeMillis(),
        )
        update(state.saved.copy(ideas = listOf(idea) + state.saved.ideas))
    }

    fun removeIdea(id: String) {
        update(state.saved.copy(ideas = state.saved.ideas.filter { it.id != id }))
    }

    fun retry() {
        viewModelScope.launch {
            refreshBars()
            refreshQuotes()
        }
    }

    private fun update(saved: AppState) {
        prefs.save(saved)
        state = state.copy(saved = saved)
    }

    private suspend fun refreshBars() {
        val token = barToken
        val symbol = state.saved.selectedSymbol()
        val interval = state.saved.selectedInterval()
        try {
            val series = repo.loadBars(symbol, interval)
            if (token != barToken) return
            state = state.copy(bars = series.bars, header = series.quote ?: state.header, loading = false, error = null)
            series.quote?.let { checkAlerts(state.quotes + (it.ticker to it)) }
        } catch (error: Exception) {
            if (token != barToken) return
            state = state.copy(loading = false, error = error.message ?: "Market data unavailable")
        }
    }

    private suspend fun refreshQuotes() {
        val symbols = (state.saved.watchlist.mapNotNull(Symbols::find) + state.saved.selectedSymbol()).distinctBy { it.ticker }
        try {
            val quotes = repo.loadQuotes(symbols).associateBy { it.ticker }
            state = state.copy(quotes = quotes)
            checkAlerts(quotes)
        } catch (_: Exception) {
            // The chart request surfaces its own error. Quotes can fail quietly.
        }
    }

    private fun checkAlerts(quotes: Map<String, Quote>) {
        var changed = false
        val next = state.saved.alerts.map { alert ->
            val price = quotes[alert.ticker]?.price
            if (price == null) return@map alert
            val previous = seenPrices[alert.ticker]
            seenPrices[alert.ticker] = price
            if (!alert.active || previous == null) return@map alert
            val crossed = if (alert.above) previous < alert.price && price >= alert.price
            else previous > alert.price && price <= alert.price
            if (!crossed) return@map alert
            changed = true
            val fired = alert.copy(active = false)
            events.tryEmit(AlertEvent(fired, price))
            fired
        }
        if (changed) update(state.saved.copy(alerts = next))
    }
}
