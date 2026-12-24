package com.yolo.ghost

import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

/** Small HTTP client for Ghost's phone API. Calls run off the main thread. */
class Api(private val prefs: Prefs) {

    class GhostError(message: String, val status: Int) : IOException(message)

    fun request(method: String, path: String, body: JSONObject? = null, base: String = prefs.serverUrl, auth: Boolean = true): JSONObject {
        val url = URL("$base/api/device$path")
        val conn = (url.openConnection() as HttpURLConnection).apply {
            requestMethod = method
            connectTimeout = 8000
            readTimeout = 15000
            setRequestProperty("Content-Type", "application/json")
            if (auth) setRequestProperty("Authorization", "Device ${prefs.token}")
            if (body != null) {
                doOutput = true
                outputStream.use { it.write(body.toString().toByteArray()) }
            }
        }
        try {
            val code = conn.responseCode
            val stream = if (code in 200..299) conn.inputStream else conn.errorStream
            val text = stream?.bufferedReader()?.use { it.readText() } ?: "{}"
            val json = try { JSONObject(text) } catch (e: Exception) { JSONObject() }
            if (code !in 200..299) throw GhostError(json.optString("error", "Ghost answered $code"), code)
            return json
        } finally {
            conn.disconnect()
        }
    }

    companion object {
        val io = Executors.newFixedThreadPool(3)

        /** Normalise what someone typed: "192.168.1.5:4000" → "http://192.168.1.5:4000". */
        fun normalise(input: String): String {
            var s = input.trim().trimEnd('/')
            if (!s.startsWith("http://") && !s.startsWith("https://")) s = "http://$s"
            if (Regex("^https?://[^/:]+$").matches(s)) s = "$s:4000"
            return s
        }
    }
}
