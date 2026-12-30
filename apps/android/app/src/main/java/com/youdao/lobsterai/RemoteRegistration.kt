package com.youdao.lobsterai

import org.json.JSONObject
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutionException
import java.util.concurrent.FutureTask

/** Foreground and background clients can start together. Never cache a credential or a failed registration. */
internal object RemoteRegistration {
    private val pending = ConcurrentHashMap<List<Any>, FutureTask<String>>()

    fun coalesce(key: List<Any>, register: () -> JSONObject): JSONObject {
        val request = FutureTask { register().toString() }
        val existing = pending.putIfAbsent(key, request)
        try {
            if (existing == null) request.run()
            return JSONObject((existing ?: request).get())
        } catch (failure: ExecutionException) {
            throw failure.cause ?: failure
        } finally {
            if (existing == null) pending.remove(key, request)
        }
    }
}
