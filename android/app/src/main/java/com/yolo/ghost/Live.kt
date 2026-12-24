package com.yolo.ghost

import android.content.Context
import android.util.Log
import io.socket.client.IO
import io.socket.client.Socket
import org.json.JSONObject

/**
 * The live line to Ghost: approval requests and messages arrive here.
 * Kept open by the notification listener service, which Android keeps
 * running while notification access is granted.
 */
object Live {
    private var socket: Socket? = null
    private var url: String = ""
    var connected = false
        private set
    var listener: ((Boolean) -> Unit)? = null

    fun start(context: Context) {
        val app = context.applicationContext
        val prefs = Prefs(app)
        if (!prefs.paired) return stop()
        if (socket != null && url == prefs.serverUrl) {
            if (socket?.connected() != true) socket?.connect()
            return
        }
        stop()
        url = prefs.serverUrl
        val opts = IO.Options().apply {
            auth = mapOf("deviceToken" to prefs.token)
            transports = arrayOf("websocket")
            reconnection = true
            reconnectionDelay = 2000
            reconnectionDelayMax = 30000
        }
        val s = IO.socket(prefs.serverUrl, opts)
        s.on(Socket.EVENT_CONNECT) {
            setConnected(true)
            catchUp(app)
        }
        s.on(Socket.EVENT_DISCONNECT) { setConnected(false) }
        s.on(Socket.EVENT_CONNECT_ERROR) { args ->
            setConnected(false)
            val msg = (args.firstOrNull() as? Exception)?.message ?: args.firstOrNull()?.toString()
            Log.w("Ghost", "connect error: $msg")
            if (msg?.contains("not paired", true) == true) {
                prefs.clearPairing()
                stop()
            }
        }
        s.on("approval:new") { args -> (args.firstOrNull() as? JSONObject)?.let { Notifier.showApproval(app, it) } }
        s.on("approval:update") { args ->
            (args.firstOrNull() as? JSONObject)?.let { if (it.optString("status") != "pending") Notifier.cancelApproval(app, it.optInt("id")) }
        }
        s.on("phone:notify") { args ->
            (args.firstOrNull() as? JSONObject)?.let {
                Notifier.showMessage(app, it.optInt("id"), it.optString("title"), it.optString("message"))
                Api.io.execute { runCatching { Api(prefs).request("POST", "/outbox/${it.optInt("id")}/ack", JSONObject()) } }
            }
        }
        socket = s
        s.connect()
    }

    /** Messages and approvals that arrived while the phone was away. */
    private fun catchUp(context: Context) {
        val api = Api(Prefs(context))
        Api.io.execute {
            runCatching {
                val out = api.request("GET", "/outbox").optJSONArray("messages")
                for (i in 0 until (out?.length() ?: 0)) {
                    val m = out!!.getJSONObject(i)
                    Notifier.showMessage(context, m.optInt("id"), m.optString("title"), m.optString("message"))
                }
                val ap = api.request("GET", "/approvals").optJSONArray("approvals")
                for (i in 0 until (ap?.length() ?: 0)) Notifier.showApproval(context, ap!!.getJSONObject(i))
            }
        }
    }

    private fun setConnected(v: Boolean) {
        connected = v
        listener?.invoke(v)
    }

    fun stop() {
        socket?.off()
        socket?.disconnect()
        socket = null
        url = ""
        setConnected(false)
    }
}
