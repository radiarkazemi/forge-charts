package com.forge.charts.data

import android.content.Context
import com.forge.charts.engine.AppState
import kotlinx.serialization.json.Json

class Prefs(context: Context) {
    private val preferences = context.getSharedPreferences("forge", Context.MODE_PRIVATE)
    private val json = Json { ignoreUnknownKeys = true }

    fun load(): AppState {
        val raw = preferences.getString(KEY, null) ?: return AppState()
        return try {
            json.decodeFromString(AppState.serializer(), raw)
        } catch (_: Exception) {
            AppState()
        }
    }

    fun save(state: AppState) {
        preferences.edit().putString(KEY, json.encodeToString(AppState.serializer(), state)).apply()
    }

    private companion object {
        const val KEY = "state.v2"
    }
}
