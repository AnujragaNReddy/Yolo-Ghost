package com.yolo.ghost

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.widget.Toast
import org.json.JSONObject

/** "Share → Ghost" from any app. No screen: sends and closes. */
class ShareActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val prefs = Prefs(this)
        if (!prefs.paired) {
            Toast.makeText(this, "Open Ghost and pair this phone first.", Toast.LENGTH_LONG).show()
            startActivity(Intent(this, MainActivity::class.java))
            finish()
            return
        }
        val text = intent.getStringExtra(Intent.EXTRA_TEXT).orEmpty()
        val subject = intent.getStringExtra(Intent.EXTRA_SUBJECT).orEmpty()
        if (text.isBlank() && subject.isBlank()) {
            Toast.makeText(this, "Nothing to send.", Toast.LENGTH_SHORT).show()
            finish()
            return
        }
        val from = referrer?.host.orEmpty()
        val body = JSONObject().put("text", text).put("subject", subject).put("from", from)
        val app = applicationContext
        Api.io.execute {
            val msg = try {
                Api(prefs).request("POST", "/share", body).optString("message", "Sent to Ghost")
            } catch (e: Exception) {
                "Ghost is not reachable: ${e.message}"
            }
            runOnUiThread { Toast.makeText(app, msg, Toast.LENGTH_LONG).show() }
        }
        finish()
    }
}
