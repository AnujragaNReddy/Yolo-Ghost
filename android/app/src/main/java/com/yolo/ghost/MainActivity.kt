package com.yolo.ghost

import android.Manifest
import android.content.ComponentName
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.service.notification.NotificationListenerService
import android.view.LayoutInflater
import android.view.View
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.appcompat.widget.SwitchCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import org.json.JSONArray
import org.json.JSONObject

class MainActivity : AppCompatActivity() {
    private lateinit var prefs: Prefs
    private lateinit var api: Api

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)
        prefs = Prefs(this)
        api = Api(prefs)
        Notifier.channels(this)

        findViewById<Button>(R.id.pairButton).setOnClickListener { pair() }
        findViewById<Button>(R.id.accessButton).setOnClickListener {
            startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS))
        }
        findViewById<Button>(R.id.permButton).setOnClickListener {
            if (Build.VERSION.SDK_INT >= 33) requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 1)
        }
        findViewById<Button>(R.id.refreshButton).setOnClickListener { loadApprovals() }
        findViewById<Button>(R.id.unpairButton).setOnClickListener {
            prefs.clearPairing()
            Live.stop()
            render()
        }
        val forward = findViewById<SwitchCompat>(R.id.forwardSwitch)
        forward.isChecked = prefs.forwardNotifications
        forward.setOnCheckedChangeListener { _, on -> prefs.forwardNotifications = on }
        val excluded = findViewById<EditText>(R.id.excludedInput)
        excluded.setText(prefs.excluded)
        findViewById<Button>(R.id.saveExcluded).setOnClickListener {
            prefs.excluded = excluded.text.toString()
            Toast.makeText(this, "Saved", Toast.LENGTH_SHORT).show()
        }
        findViewById<Button>(R.id.testButton).setOnClickListener { sendTest() }

        Live.listener = { runOnUiThread { renderConnection() } }
    }

    override fun onResume() {
        super.onResume()
        render()
        if (prefs.paired) {
            Live.start(this)
            // Ask Android to (re)bind the listener if access was just granted.
            if (hasNotificationAccess()) NotificationListenerService.requestRebind(ComponentName(this, GhostListener::class.java))
            loadApprovals()
        }
    }

    override fun onDestroy() {
        Live.listener = null
        super.onDestroy()
    }

    private fun hasNotificationAccess() = NotificationManagerCompat.getEnabledListenerPackages(this).contains(packageName)

    private fun canPostNotifications() =
        Build.VERSION.SDK_INT < 33 || ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED

    private fun render() {
        val paired = prefs.paired
        findViewById<View>(R.id.pairPanel).visibility = if (paired) View.GONE else View.VISIBLE
        findViewById<View>(R.id.mainPanel).visibility = if (paired) View.VISIBLE else View.GONE
        if (!paired) {
            if (prefs.serverUrl.isNotBlank()) findViewById<EditText>(R.id.serverInput).setText(prefs.serverUrl)
            findViewById<EditText>(R.id.nameInput).apply { if (text.isBlank()) setText("${Build.MANUFACTURER} ${Build.MODEL}".trim()) }
            return
        }
        findViewById<TextView>(R.id.accountText).text = "${prefs.account}\n${prefs.serverUrl}"
        val access = hasNotificationAccess()
        findViewById<TextView>(R.id.accessText).text =
            if (access) "Notification access: on" else "Notification access is off. Ghost cannot see notifications or stay connected in the background."
        findViewById<Button>(R.id.accessButton).text = if (access) "Change notification access" else "Turn on notification access"
        val canPost = canPostNotifications()
        findViewById<Button>(R.id.permButton).visibility = if (canPost) View.GONE else View.VISIBLE
        renderConnection()
    }

    private fun renderConnection() {
        val t = findViewById<TextView>(R.id.connText)
        t.text = if (Live.connected) "● Connected to Ghost" else "○ Not connected — same Wi-Fi as the computer?"
        t.setTextColor(getColor(if (Live.connected) R.color.ok else R.color.muted))
    }

    private fun pair() {
        val server = Api.normalise(findViewById<EditText>(R.id.serverInput).text.toString())
        val code = findViewById<EditText>(R.id.codeInput).text.toString().filter { it.isDigit() }
        val name = findViewById<EditText>(R.id.nameInput).text.toString().ifBlank { Build.MODEL }
        val status = findViewById<TextView>(R.id.pairStatus)
        if (code.length != 6) {
            status.text = "Enter the 6-digit code from Ghost → Phone."
            return
        }
        status.text = "Connecting to $server…"
        val button = findViewById<Button>(R.id.pairButton).apply { isEnabled = false }
        Api.io.execute {
            try {
                val body = JSONObject().put("code", code).put("name", name).put("platform", "android")
                val res = api.request("POST", "/pair", body, base = server, auth = false)
                prefs.serverUrl = server
                prefs.token = res.getString("token")
                val user = res.optJSONObject("user")
                prefs.account = "Paired with ${user?.optString("displayName") ?: "Ghost"} (@${user?.optString("username")})"
                runOnUiThread {
                    button.isEnabled = true
                    status.text = ""
                    Toast.makeText(this, "Paired!", Toast.LENGTH_SHORT).show()
                    if (Build.VERSION.SDK_INT >= 33 && !canPostNotifications()) requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 1)
                    Live.start(this)
                    render()
                }
            } catch (e: Exception) {
                runOnUiThread {
                    button.isEnabled = true
                    status.text = when (e) {
                        is Api.GhostError -> e.message
                        else -> "Could not reach $server. Check the address, that Ghost is running, and that both are on the same Wi-Fi. (${e.message})"
                    }
                }
            }
        }
    }

    private fun sendTest() {
        Api.io.execute {
            val msg = try {
                val res = api.request("POST", "/share", JSONObject().put("text", "Hello from ${Build.MODEL}").put("subject", "Test from phone"))
                res.optString("message", "Sent")
            } catch (e: Exception) {
                "Failed: ${e.message}"
            }
            runOnUiThread { Toast.makeText(this, msg, Toast.LENGTH_LONG).show() }
        }
    }

    private fun loadApprovals() {
        if (!prefs.paired) return
        Api.io.execute {
            val list = try {
                api.request("GET", "/approvals").optJSONArray("approvals") ?: JSONArray()
            } catch (e: Api.GhostError) {
                if (e.status == 401) runOnUiThread { prefs.clearPairing(); Live.stop(); render() }
                JSONArray()
            } catch (e: Exception) {
                null
            }
            runOnUiThread { showApprovals(list) }
        }
    }

    private fun showApprovals(list: JSONArray?) {
        val box = findViewById<LinearLayout>(R.id.approvalList)
        val empty = findViewById<TextView>(R.id.approvalEmpty)
        box.removeAllViews()
        if (list == null) {
            empty.text = "Could not reach Ghost."
            empty.visibility = View.VISIBLE
            return
        }
        empty.text = "Nothing is waiting for you."
        empty.visibility = if (list.length() == 0) View.VISIBLE else View.GONE
        for (i in 0 until list.length()) {
            val a = list.getJSONObject(i)
            val row = LayoutInflater.from(this).inflate(R.layout.item_approval, box, false)
            row.findViewById<TextView>(R.id.approvalSummary).text = a.optString("summary")
            row.findViewById<TextView>(R.id.approvalRun).text = a.optString("runTitle")
            row.findViewById<Button>(R.id.approveBtn).setOnClickListener { decide(a.optInt("id"), true) }
            row.findViewById<Button>(R.id.rejectBtn).setOnClickListener { decide(a.optInt("id"), false) }
            box.addView(row)
        }
    }

    private fun decide(id: Int, approve: Boolean) {
        Api.io.execute {
            val msg = try {
                api.request("POST", "/approvals/$id", JSONObject().put("approved", approve))
                Notifier.cancelApproval(this, id)
                if (approve) "Approved" else "Rejected"
            } catch (e: Exception) {
                e.message ?: "Failed"
            }
            runOnUiThread {
                Toast.makeText(this, msg, Toast.LENGTH_SHORT).show()
                loadApprovals()
            }
        }
    }
}
