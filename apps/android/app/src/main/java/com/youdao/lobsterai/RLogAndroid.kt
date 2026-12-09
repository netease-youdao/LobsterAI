package com.youdao.lobsterai

import android.util.AtomicFile
import okhttp3.Call
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.util.UUID
import java.util.concurrent.TimeUnit

/** Separate clients: no application auth interceptors, cookie jar, cache, redirects or automatic retry. */
internal fun rlogHttpClient() = OkHttpClient.Builder()
    .connectTimeout(10, TimeUnit.SECONDS).readTimeout(10, TimeUnit.SECONDS).callTimeout(10, TimeUnit.SECONDS)
    .followRedirects(false).followSslRedirects(false).retryOnConnectionFailure(false).build()

internal class RLogHttpTransport : RLogTransport {
    private val client = rlogHttpClient()
    private val lock = Any()
    private var active: Call? = null
    override fun send(url: String, permitted: () -> Boolean): RLogResponse {
        val call = client.newCall(Request.Builder().url(url).get().build())
        synchronized(lock) { active = call }
        try {
            if (!permitted()) throw IOException("Collection disabled")
            return call.execute().use { response ->
                // No need to allocate or parse the collector response body.
                RLogResponse(response.code, response.header("Retry-After")?.toLongOrNull()?.coerceIn(0, 300)?.times(1000) ?: 0)
            }
        } finally { synchronized(lock) { if (active === call) active = null } }
    }
    override fun cancel() { synchronized(lock) { active?.cancel() } }
}

internal class RLogInstallationStore(private val directory: File) {
    fun load(channel: String): RLogInstallation {
        check(RLogEvent.channel(channel))
        check(directory.isDirectory || directory.mkdirs())
        val file = File(directory, "installation-v1.json")
        val atomic = AtomicFile(file)
        if (file.exists() || File(file.path + ".bak").exists()) {
            val bytes = atomic.openRead().use { input ->
                val out = java.io.ByteArrayOutputStream()
                val buffer = ByteArray(512)
                while (true) {
                    val count = input.read(buffer)
                    if (count < 0) break
                    check(out.size() + count <= 4096)
                    out.write(buffer, 0, count)
                }
                out.toByteArray()
            }
            val json = JSONObject(String(bytes, Charsets.UTF_8))
            val id = json.getString("uuid"); val first = json.getString("firstChannel")
            check(RLogEvent.uuid(id) && RLogEvent.channel(first))
            return RLogInstallation(id, first)
        }
        val identity = RLogInstallation(UUID.randomUUID().toString(), channel)
        val bytes = JSONObject().put("uuid", identity.uuid).put("firstChannel", channel).toString().toByteArray()
        val stream = atomic.startWrite()
        try {
            stream.write(bytes); atomic.finishWrite(stream)
            // AtomicFile can log a rename failure without throwing; never report an unsaved UUID.
            check(file.isFile && file.length() == bytes.size.toLong())
            check(atomic.openRead().use { it.readBytes() }.contentEquals(bytes))
        }
        catch (error: Exception) { atomic.failWrite(stream); throw error }
        return identity
    }
}

/** Bodies are capped while streaming, before JSON allocation. Never returns partial JSON. */
internal fun readRLogIdentity(call: Call): JSONObject? = call.execute().use { response ->
    if (response.code != 200) return null
    val body = response.body ?: return null
    if (body.contentLength() > 256 * 1024) return null
    val bytes = body.byteStream().use { input ->
        val out = java.io.ByteArrayOutputStream()
        val buffer = ByteArray(4096)
        while (true) {
            val count = input.read(buffer)
            if (count < 0) break
            if (out.size() + count > 256 * 1024) return null
            out.write(buffer, 0, count)
        }
        out.toByteArray()
    }
    val envelope = JSONObject(String(bytes, Charsets.UTF_8))
    if (envelope.optInt("code", -1) == 0) envelope.optJSONObject("data") else null
}
