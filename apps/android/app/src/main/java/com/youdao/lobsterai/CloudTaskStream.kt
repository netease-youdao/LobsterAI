package com.youdao.lobsterai

import android.util.Log
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import okhttp3.*
import org.json.JSONArray
import org.json.JSONObject
import java.net.URI
import java.time.Instant

internal fun validCloudSocket(ticket: JSONObject, origin: java.net.URL): String {
    require(ticket.getInt("protocolVersion") == 1 && Instant.parse(ticket.getString("expiresAt")) > Instant.now())
    val uri = URI(ticket.getString("wsUrl"))
    require(origin.protocol == "https" && uri.scheme == "wss" && uri.host.equals(origin.host, true) &&
        (if (uri.port == -1) 443 else uri.port) == (if (origin.port == -1) 443 else origin.port) &&
        uri.rawUserInfo == null && uri.fragment == null && uri.rawPath == "/api/cloud/v1/ws")
    val query = uri.rawQuery.split('&')
    require(query.size == 2 && "protocolVersion=1" in query && query.any { it.startsWith("ticket=") && it.length > 7 })
    return uri.toString()
}

private suspend fun Channel<String>.nextFrame(): JSONObject =
    JSONObject(withTimeoutOrNull(20_000) { receiveCatching().getOrNull() } ?: throw java.io.IOException())

private suspend fun CloudWorkspace.openCloudSocket(frames: Channel<String>): WebSocket {
    val ticket = api.json("connection-tickets", cloudObject("protocolVersion" to 1, "clientConnectionId" to cloudUuid()))
    return api.sockets.newWebSocket(Request.Builder().url(validCloudSocket(ticket, api.scope.apiBaseUrl)).build(),
        object : WebSocketListener() {
            override fun onMessage(ws: WebSocket, text: String) {
                if (text.length > 65536 || frames.trySend(text).isFailure) ws.cancel()
            }
            override fun onFailure(ws: WebSocket, t: Throwable, response: Response?) {
                if (BuildConfig.DEBUG) Log.d("LobsterCloud", "stream failure http=" + (response?.code ?: "none"))
                frames.close()
            }
            override fun onClosing(ws: WebSocket, code: Int, reason: String) { frames.close() }
        })
}

internal suspend fun CloudWorkspace.watchActivity() = coroutineScope {
    val updates = Channel<Unit>(Channel.CONFLATED)
    launch {
        for (update in updates) {
            while (listBusy) delay(75)
            list(keepVisibleRows = true)
            delay(300)
        }
    }
    var backoff = 2L
    try {
        updates.trySend(Unit)
        while (isActive) {
            val frames = Channel<String>(64)
            var socket: WebSocket? = null
            try {
                socket = openCloudSocket(frames)
                val hello = frames.nextFrame()
                require(hello.field("type") == "hello" && hello.optInt("protocolVersion") == 1)
                val interval = hello.optLong("heartbeatSeconds", 25).coerceIn(1, 60) * 1000
                val request = cloudUuid()
                check(socket.send(cloudObject("type" to "task-activity.subscribe", "requestId" to request).toString()))
                val ack = frames.nextFrame()
                require(ack.field("type") == "task-activity.subscribed" && ack.field("requestId") == request)
                backoff = 2
                schedules.subscribed = true
                updates.trySend(Unit)
                var missed = 0
                while (isActive) {
                    val received = withTimeoutOrNull(interval) { frames.receiveCatching() }
                    if (received == null) {
                        if (++missed > 2) break
                        check(socket.send(cloudObject("type" to "ping", "requestId" to cloudUuid()).toString()))
                        continue
                    }
                    api.checkScope()
                    missed = 0
                    when (JSONObject(received.getOrNull() ?: break).field("type")) {
                        "task-activity.invalidated" -> {
                            schedules.requestRefresh()
                            updates.trySend(Unit)
                        }
                        "pong" -> Unit
                        else -> break
                    }
                }
            } catch (e: CancellationException) { throw e }
            catch (_: Exception) { /* Obtain a fresh ticket on reconnect. */ }
            finally { schedules.subscribed = false; frames.cancel(); socket?.cancel() }
            delay(backoff * 1000)
            backoff = minOf(30, backoff * 2)
        }
    } finally { updates.close() }
}

/** One foreground subscription. HTTP bridges handshake failures and discontinuities. */
internal suspend fun CloudWorkspace.watch(id: String, onRemoved: () -> Unit) {
    var backoff = 2
    while (currentCoroutineContext().isActive && taskId == id) {
        val frames = Channel<String>(64)
        var socket: WebSocket? = null
        try {
            val after = appliedSeq ?: snapshot?.getString("snapshotSeq") ?: return
            socket = openCloudSocket(frames)
            val hello = frames.nextFrame()
            require(hello.field("type") == "hello" && hello.getInt("protocolVersion") == 1)
            val interval = hello.optLong("heartbeatSeconds",25).coerceIn(1,60) * 1000
            val req = cloudUuid()
            socket.send(cloudObject("type" to "subscribe","requestId" to req,
                "tasks" to JSONArray().put(cloudObject("taskId" to id,"afterSeq" to after,
                    "messageProjectionVersion" to messageProjectionVersion))).toString())
            val ack = frames.nextFrame()
            require(ack.field("type") == "subscribed" && ack.field("requestId") == req && ack.cloudRows("tasks").any {
                it.field("taskId") == id && it.field("afterSeq") == after
            })
            if (BuildConfig.DEBUG) Log.d("LobsterCloud", "stream subscribed")
            backoff = 2
            var missed = 0
            while (taskId == id) {
                val received = withTimeoutOrNull(interval) { frames.receiveCatching() }
                if (received == null) {
                    if (++missed > 2) break
                    socket.send(cloudObject("type" to "ping","requestId" to cloudUuid()).toString()); continue
                }
                val event = JSONObject(received.getOrNull() ?: break)
                api.checkScope(); missed = 0
                when (event.field("type")) {
                    "resync.required", "subscription.closed" -> {
                        if (event.field("taskId") == id) refresh(id)
                        break
                    }
                    "pong" -> Unit
                    "task.event" -> {
                        require(event.field("taskId") == id && event.getInt("protocolVersion") == 1)
                        if (event.field("eventType") == "task.deleted") { onRemoved(); return }
                        if (!applyEvent(event)) refresh(id)
                    }
                    else -> break
                }
            }
        } catch (e: CancellationException) { throw e }
        catch (_: Exception) { /* Reconnect with a new one-use ticket. */ }
        finally { frames.cancel(); socket?.cancel() }
        repeat(backoff) {
            delay(1000)
            if (it % 3 == 0 && taskId == id) {
                try {
                    val after = appliedSeq ?: snapshot?.getString("snapshotSeq") ?: return
                    val replay = api.json("tasks/" + cloudId(id) + "/events",
                        query = mapOf("afterSeq" to after,"limit" to "100") + projectionQuery)
                    if (replay.field("latestSeq") != after) {
                        val items = replay.cloudRows("items")
                        if (items.any { row -> row.field("taskId") == id && row.field("eventType") == "task.deleted" }) {
                            onRemoved()
                            return
                        }
                        if (items.isEmpty() || items.any { !applyEvent(it) }) refresh(id)
                    }
                } catch (e: CancellationException) { throw e }
                catch (e: CloudFailure) {
                    if (e.status == 404) { onRemoved(); return }
                    if (e.status == 410) refresh(id)
                } catch (_: java.io.IOException) { /* Retry after backoff. */ }
            }
        }
        backoff = (backoff * 2).coerceAtMost(30)
    }
}
