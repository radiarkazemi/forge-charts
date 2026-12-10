# Forge Charts for Android

Native phone terminal for phase 1 of the web app. The chart surface matches the mobile web widget: profile and symbol pill with scrolling timeframes, a left drawing rail, the symbol legend with last price and session line, green and red candles, the price scale with the countdown tag, the Forge mark, and the date-range footer (clock, log, auto).

The chart is drawn in the app. It does not embed the TradingView Charting Library, so it can ship without that license. Pan, pinch-zoom, and a drag on the price scale are handled on the canvas. Long-press reads OHLC. Double-tap jumps back to the live bar. The star on the footer opens the watchlist.

## What you can do

- Candles, colored candles, bars, line, area, and Heikin Ashi
- Intervals from 1 minute to 1 month (4 hour bars are rolled up from 1 hour on Yahoo)
- SMA 20, EMA 21, Bollinger Bands, and volume
- Horizontal lines, trend lines, and an eraser
- A watchlist saved on the device, opened over the chart
- Price alerts that fire when the last price crosses the level, with a phone notification

## Market data

Quotes and history come from the same public feeds the web app uses as fallbacks:

- Yahoo Finance chart and spark for FX, metals, indices, stocks, and crypto
- Binance spot klines and 24 hour tickers for crypto, with Yahoo used when Binance answers 451

Gold (`XAUUSD`) is the COMEX front month (`GC=F`). That tracks spot gold and can sit a few dollars away from a broker spot book. Iran domestic gold and the Faraz session stay on the web terminal, which is the one wired to that feed.

## Build

Java 17+, Android SDK 35, and build-tools 35.

```bash
cd android
echo "sdk.dir=$ANDROID_HOME" > local.properties
./gradlew :chart-engine:test :app:assembleDebug
```

The debug APK is `app/build/outputs/apk/debug/app-debug.apk`. A copy you can install is committed at [`dist/Forge.apk`](./dist/Forge.apk):

https://github.com/radiarkazemi/forge-charts/raw/cursor/android-trading-app-df9e/android/dist/Forge.apk
