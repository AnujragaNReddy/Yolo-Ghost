package com.yolo.ghost

import android.content.Context

/** What the app remembers: the Ghost address, this phone's token, and filters. */
class Prefs(context: Context) {
    private val p = context.getSharedPreferences("ghost", Context.MODE_PRIVATE)

    var serverUrl: String
        get() = p.getString("server", "") ?: ""
        set(v) = p.edit().putString("server", v.trimEnd('/')).apply()

    var token: String
        get() = p.getString("token", "") ?: ""
        set(v) = p.edit().putString("token", v).apply()

    var account: String
        get() = p.getString("account", "") ?: ""
        set(v) = p.edit().putString("account", v).apply()

    var forwardNotifications: Boolean
        get() = p.getBoolean("forward", true)
        set(v) = p.edit().putBoolean("forward", v).apply()

    /** Package names (or parts of them) never forwarded, comma separated. */
    var excluded: String
        get() = p.getString("excluded", DEFAULT_EXCLUDED) ?: DEFAULT_EXCLUDED
        set(v) = p.edit().putString("excluded", v).apply()

    val paired: Boolean get() = serverUrl.isNotBlank() && token.isNotBlank()

    fun isExcluded(pkg: String): Boolean =
        pkg == BuildConfigShim.PACKAGE || pkg == "android" || excluded.split(',').map { it.trim() }.filter { it.isNotEmpty() }.any { pkg.contains(it, ignoreCase = true) }

    fun clearPairing() {
        p.edit().remove("token").remove("account").apply()
    }

    companion object {
        // Banking/OTP and system noise are off by default; edit in the app.
        const val DEFAULT_EXCLUDED = "com.android.systemui, com.google.android.gms, com.android.providers.downloads"
    }
}

object BuildConfigShim {
    const val PACKAGE = "com.yolo.ghost"
}
