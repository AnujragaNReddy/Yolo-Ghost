package com.yolo.ghost

import android.app.Notification
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import org.json.JSONObject

/** Forwards phone notifications to Ghost, and keeps the live line open. */
class GhostListener : NotificationListenerService() {
    private val recent = LinkedHashMap<String, Long>()

    override fun onListenerConnected() {
        Notifier.channels(this)
        Live.start(this)
    }

    override fun onListenerDisconnected() {
        // Android may unbind us; the line is reopened when the app or service starts again.
    }

    override fun onNotificationPosted(sbn: StatusBarNotification) {
        val prefs = Prefs(this)
        if (!prefs.paired || !prefs.forwardNotifications) return
        if (prefs.isExcluded(sbn.packageName)) return
        val n = sbn.notification ?: return
        if (sbn.isOngoing || (n.flags and Notification.FLAG_GROUP_SUMMARY) != 0) return
        val extras = n.extras
        val title = extras.getCharSequence(Notification.EXTRA_TITLE)?.toString().orEmpty()
        val text = (extras.getCharSequence(Notification.EXTRA_BIG_TEXT) ?: extras.getCharSequence(Notification.EXTRA_TEXT))?.toString().orEmpty()
        if (title.isBlank() && text.isBlank()) return

        // Apps re-post the same notification when it updates; send each once.
        val key = "${sbn.packageName}|$title|$text"
        val now = System.currentTimeMillis()
        if ((recent[key] ?: 0L) > now - 60_000) return
        recent[key] = now
        if (recent.size > 200) recent.remove(recent.keys.first())

        val appName = runCatching {
            packageManager.getApplicationLabel(packageManager.getApplicationInfo(sbn.packageName, 0)).toString()
        }.getOrDefault(sbn.packageName)

        val body = JSONObject()
            .put("app", sbn.packageName)
            .put("appName", appName)
            .put("title", title.take(500))
            .put("text", text.take(4000))
            .put("postedAt", sbn.postTime)
        Api.io.execute { runCatching { Api(prefs).request("POST", "/notification", body) } }
        Live.start(this)
    }
}
