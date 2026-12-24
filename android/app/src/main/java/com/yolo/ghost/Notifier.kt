package com.yolo.ghost

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import org.json.JSONObject

/** Ghost's own notifications on the phone: approvals (with buttons) and messages. */
object Notifier {
    const val CH_APPROVALS = "approvals"
    const val CH_MESSAGES = "messages"
    const val CH_SERVICE = "service"

    fun channels(context: Context) {
        val nm = context.getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(CH_APPROVALS, "Approvals", NotificationManager.IMPORTANCE_HIGH).apply {
            description = "Ghost asks before risky steps"
        })
        nm.createNotificationChannel(NotificationChannel(CH_MESSAGES, "Messages from Ghost", NotificationManager.IMPORTANCE_DEFAULT))
        nm.createNotificationChannel(NotificationChannel(CH_SERVICE, "Connection", NotificationManager.IMPORTANCE_MIN))
    }

    private fun allowed(context: Context) =
        Build.VERSION.SDK_INT < 33 || ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED

    private fun openApp(context: Context): PendingIntent =
        PendingIntent.getActivity(context, 0, Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP), PendingIntent.FLAG_IMMUTABLE)

    fun approvalId(id: Int) = 10_000 + id

    fun showApproval(context: Context, a: JSONObject) {
        if (!allowed(context)) return
        val id = a.optInt("id")
        fun action(approve: Boolean): PendingIntent {
            val i = Intent(context, ApprovalReceiver::class.java)
                .setAction(if (approve) ApprovalReceiver.APPROVE else ApprovalReceiver.REJECT)
                .putExtra("id", id)
            return PendingIntent.getBroadcast(context, id * 2 + if (approve) 1 else 0, i, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        }
        val n = NotificationCompat.Builder(context, CH_APPROVALS)
            .setSmallIcon(R.drawable.ic_ghost)
            .setContentTitle("Approve? ${a.optString("summary")}")
            .setContentText(a.optString("runTitle", "Ghost"))
            .setStyle(NotificationCompat.BigTextStyle().bigText("${a.optString("summary")}\n\nFrom: ${a.optString("runTitle", "a run")}"))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(NotificationCompat.CATEGORY_REMINDER)
            .setContentIntent(openApp(context))
            .addAction(0, "Approve", action(true))
            .addAction(0, "Reject", action(false))
            .setAutoCancel(true)
            .build()
        try { NotificationManagerCompat.from(context).notify(approvalId(id), n) } catch (_: SecurityException) {}
    }

    fun cancelApproval(context: Context, id: Int) = NotificationManagerCompat.from(context).cancel(approvalId(id))

    fun showMessage(context: Context, id: Int, title: String, message: String) {
        if (!allowed(context)) return
        val n = NotificationCompat.Builder(context, CH_MESSAGES)
            .setSmallIcon(R.drawable.ic_ghost)
            .setContentTitle(title)
            .setContentText(message)
            .setStyle(NotificationCompat.BigTextStyle().bigText(message))
            .setContentIntent(openApp(context))
            .setAutoCancel(true)
            .build()
        try { NotificationManagerCompat.from(context).notify(20_000 + id, n) } catch (_: SecurityException) {}
    }
}
