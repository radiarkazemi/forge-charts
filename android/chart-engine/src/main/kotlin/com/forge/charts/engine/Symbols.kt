package com.forge.charts.engine

import java.util.Locale

object Symbols {
    val all: List<Symbol> = listOf(
        symbol("XAUUSD", "Gold Spot / U.S. Dollar", SymbolType.COMMODITY, 2, yahoo = "GC=F"),
        symbol("XAGUSD", "Silver Spot / U.S. Dollar", SymbolType.COMMODITY, 3, yahoo = "SI=F"),
        symbol("USOIL", "WTI Crude Oil", SymbolType.COMMODITY, 2, yahoo = "CL=F"),
        symbol("EURUSD", "Euro / U.S. Dollar", SymbolType.FOREX, 5, yahoo = "EURUSD=X"),
        symbol("GBPUSD", "British Pound / U.S. Dollar", SymbolType.FOREX, 5, yahoo = "GBPUSD=X"),
        symbol("USDJPY", "U.S. Dollar / Japanese Yen", SymbolType.FOREX, 3, yahoo = "USDJPY=X"),
        symbol("AUDUSD", "Australian Dollar / U.S. Dollar", SymbolType.FOREX, 5, yahoo = "AUDUSD=X"),
        symbol("USDCHF", "U.S. Dollar / Swiss Franc", SymbolType.FOREX, 5, yahoo = "USDCHF=X"),
        symbol("USDCAD", "U.S. Dollar / Canadian Dollar", SymbolType.FOREX, 5, yahoo = "USDCAD=X"),
        symbol("NZDUSD", "New Zealand Dollar / U.S. Dollar", SymbolType.FOREX, 5, yahoo = "NZDUSD=X"),
        symbol("EURGBP", "Euro / British Pound", SymbolType.FOREX, 5, yahoo = "EURGBP=X"),
        symbol("EURJPY", "Euro / Japanese Yen", SymbolType.FOREX, 3, yahoo = "EURJPY=X"),
        symbol("GBPJPY", "British Pound / Japanese Yen", SymbolType.FOREX, 3, yahoo = "GBPJPY=X"),
        symbol("BTCUSD", "Bitcoin / U.S. Dollar", SymbolType.CRYPTO, 2, yahoo = "BTC-USD", binance = "BTCUSDT"),
        symbol("ETHUSD", "Ethereum / U.S. Dollar", SymbolType.CRYPTO, 2, yahoo = "ETH-USD", binance = "ETHUSDT"),
        symbol("SOLUSD", "Solana / U.S. Dollar", SymbolType.CRYPTO, 3, yahoo = "SOL-USD", binance = "SOLUSDT"),
        symbol("BNBUSD", "BNB / U.S. Dollar", SymbolType.CRYPTO, 2, yahoo = "BNB-USD", binance = "BNBUSDT"),
        symbol("XRPUSD", "XRP / U.S. Dollar", SymbolType.CRYPTO, 4, yahoo = "XRP-USD", binance = "XRPUSDT"),
        symbol("DOGEUSD", "Dogecoin / U.S. Dollar", SymbolType.CRYPTO, 5, yahoo = "DOGE-USD", binance = "DOGEUSDT"),
        symbol("ADAUSD", "Cardano / U.S. Dollar", SymbolType.CRYPTO, 4, yahoo = "ADA-USD", binance = "ADAUSDT"),
        symbol("AVAXUSD", "Avalanche / U.S. Dollar", SymbolType.CRYPTO, 3, yahoo = "AVAX-USD", binance = "AVAXUSDT"),
        symbol("LINKUSD", "Chainlink / U.S. Dollar", SymbolType.CRYPTO, 3, yahoo = "LINK-USD", binance = "LINKUSDT"),
        symbol("NAS100", "US 100 Cash", SymbolType.INDEX, 2, yahoo = "NQ=F"),
        symbol("US30", "US 30 Cash", SymbolType.INDEX, 2, yahoo = "YM=F"),
        symbol("US500", "US 500 Cash", SymbolType.INDEX, 2, yahoo = "ES=F"),
        symbol("SPX", "S&P 500", SymbolType.INDEX, 2, yahoo = "^GSPC"),
        symbol("NDX", "Nasdaq 100", SymbolType.INDEX, 2, yahoo = "^NDX"),
        symbol("GER40", "Germany 40", SymbolType.INDEX, 2, yahoo = "^GDAXI"),
        symbol("UK100", "UK 100", SymbolType.INDEX, 2, yahoo = "^FTSE"),
        symbol("JPN225", "Japan 225", SymbolType.INDEX, 2, yahoo = "^N225"),
        symbol("AAPL", "Apple", SymbolType.STOCK, 2, yahoo = "AAPL"),
        symbol("MSFT", "Microsoft", SymbolType.STOCK, 2, yahoo = "MSFT"),
        symbol("NVDA", "NVIDIA", SymbolType.STOCK, 2, yahoo = "NVDA"),
        symbol("TSLA", "Tesla", SymbolType.STOCK, 2, yahoo = "TSLA"),
        symbol("AMZN", "Amazon", SymbolType.STOCK, 2, yahoo = "AMZN"),
        symbol("GOOGL", "Alphabet", SymbolType.STOCK, 2, yahoo = "GOOGL"),
        symbol("META", "Meta", SymbolType.STOCK, 2, yahoo = "META"),
    )

    val defaultWatchlist: List<String> = listOf(
        "XAUUSD",
        "BTCUSD",
        "ETHUSD",
        "EURUSD",
        "SPX",
        "AAPL",
        "NVDA",
        "TSLA",
        "USOIL",
    )

    private val byTicker = all.associateBy { it.ticker }
    private val byYahoo = all.mapNotNull { symbol -> symbol.yahoo?.let { it to symbol.ticker } }.toMap()

    fun find(ticker: String): Symbol? = byTicker[ticker.trim().uppercase(Locale.US)]

    fun tickerForYahoo(feedSymbol: String): String? = byYahoo[feedSymbol]

    fun search(query: String, type: SymbolType? = null): List<Symbol> {
        val needle = query.trim().lowercase()
        return all.filter { symbol ->
            (type == null || symbol.type == type) &&
                (needle.isEmpty() ||
                    symbol.ticker.lowercase().contains(needle) ||
                    symbol.name.lowercase().contains(needle))
        }
    }
}

private fun symbol(
    ticker: String,
    name: String,
    type: SymbolType,
    precision: Int,
    yahoo: String?,
    binance: String? = null,
    currency: String = "USD",
): Symbol = Symbol(ticker, name, type, precision, currency, yahoo, binance)
