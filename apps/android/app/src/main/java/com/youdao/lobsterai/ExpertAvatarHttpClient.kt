package com.youdao.lobsterai

import okhttp3.Cache
import okhttp3.CacheControl
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import java.io.ByteArrayOutputStream
import java.io.Closeable
import java.io.File
import java.io.IOException
import java.util.concurrent.TimeUnit

internal interface ExpertAvatarTransport : Closeable {
    fun get(url: String, limit: Int, image: Boolean = false): ByteArray
    fun discardImage(url: String)
    fun cancel()
}

/** A dedicated public client: no app interceptors, credentials, cookies or redirects. */
internal class ExpertAvatarHttpClient(directory: File) : ExpertAvatarTransport {
    private val cache = Cache(directory, 32L * 1024 * 1024)
    private val client = OkHttpClient.Builder().cache(cache)
        .followRedirects(false).followSslRedirects(false)
        .connectTimeout(15, TimeUnit.SECONDS).readTimeout(15, TimeUnit.SECONDS)
        .callTimeout(25, TimeUnit.SECONDS).build()

    override fun get(url: String, limit: Int, image: Boolean): ByteArray {
        val request = Request.Builder().url(url).build()
        if (image) {
            client.newCall(request.newBuilder().cacheControl(CacheControl.FORCE_CACHE).build()).execute().use {
                if (it.code == 200) return read(it, limit)
            }
        }
        return client.newCall(if (image) request else request.newBuilder().cacheControl(CacheControl.FORCE_NETWORK).build())
            .execute().use { read(it, limit) }
    }
    private fun read(response: Response, limit: Int): ByteArray {
        if (response.code != 200) throw IOException("Invalid avatar response")
        val body = response.body ?: throw IOException("Empty avatar response")
        if (body.contentLength() > limit) throw IOException("Avatar response too large")
        return body.byteStream().use { input ->
            val out = ByteArrayOutputStream()
            val buffer = ByteArray(8192)
            while (true) {
                val count = input.read(buffer)
                if (count < 0) break
                if (out.size() + count > limit) throw IOException("Avatar response too large")
                out.write(buffer, 0, count)
            }
            out.toByteArray()
        }
    }
    override fun discardImage(url: String) {
        runCatching {
            val urls = cache.urls()
            while (urls.hasNext()) if (urls.next() == url) urls.remove()
        }
    }
    override fun cancel() = client.dispatcher.cancelAll()
    override fun close() { cancel(); cache.close(); client.connectionPool.evictAll() }
}
