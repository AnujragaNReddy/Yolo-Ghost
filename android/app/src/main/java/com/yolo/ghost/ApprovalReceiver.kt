package com.yolo.ghost

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.widget.Toast
import org.json.JSONObject

/** The Approve / Reject buttons on an approval notification. */
class ApprovalReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val id = intent.getIntExtra("id", -1)
        if (id < 0) return
        val approve = intent.action == APPROVE
        val pending = goAsync()
        val app = context.applicationContext
        Api.io.execute {
            val msg = try {
                Api(Prefs(app)).request("POST", "/approvals/$id", JSONObject().put("approved", approve))
                if (approve) "Approved" else "Rejected"
            } catch (e: Exception) {
                "Could not reach Ghost: ${e.message}"
            }
            Notifier.cancelApproval(app, id)
            android.os.Handler(android.os.Looper.getMainLooper()).post {
                Toast.makeText(app, msg, Toast.LENGTH_SHORT).show()
                pending.finish()
            }
        }
    }

    companion object {
        const val APPROVE = "com.yolo.ghost.APPROVE"
        const val REJECT = "com.yolo.ghost.REJECT"
    }
}
