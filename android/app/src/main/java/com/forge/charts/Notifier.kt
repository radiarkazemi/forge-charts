package com.forge.charts

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import com.forge.charts.engine.Symbols
import com.forge.charts.engine.formatPrice

fun notifyAlert(context: Context, event: AlertEvent) {
    if (Build.VERSION.SDK_INT >= 33 &&
        ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
    ) {
        return
    }
    val manager = context.getSystemService(NotificationManager::class.java)
    if (Build.VERSION.SDK_INT >= 26) {
        manager.createNotificationChannel(
            NotificationChannel(CHANNEL, "Price alerts", NotificationManager.IMPORTANCE_HIGH),
        )
    }
    val symbol = Symbols.find(event.alert.ticker)
    val precision = symbol?.precision ?: 2
    val direction = if (event.alert.above) "crossed above" else "crossed below"
    val text = "${symbol?.name ?: event.alert.ticker} $direction ${formatPrice(event.alert.price, precision)}"
    val notification = NotificationCompat.Builder(context, CHANNEL)
        .setSmallIcon(R.drawable.ic_stat_forge)
        .setContentTitle("${event.alert.ticker} alert")
        .setContentText(text)
        .setStyle(NotificationCompat.BigTextStyle().bigText("$text. Last ${formatPrice(event.price, precision)}."))
        .setAutoCancel(true)
        .setPriority(NotificationCompat.PRIORITY_HIGH)
        .build()
    NotificationManagerCompat.from(context).notify(event.alert.id.hashCode(), notification)
}

private const val CHANNEL = "forge-alerts"
