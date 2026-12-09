package com.youdao.lobsterai

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import okhttp3.Request
import okhttp3.WebSocket
import okio.ByteString
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

/** Exercises real subscription state and wire frames, without a live server or account. */
@RunWith(AndroidJUnit4::class)
class RemoteRealtimeRecoveryTest {
    private class Socket : WebSocket {
        val frames=mutableListOf<JSONObject>()
        override fun request()=Request.Builder().url("https://localhost/").build()
        override fun queueSize()=0L
        override fun send(text:String):Boolean { frames+=JSONObject(text); return true }
        override fun send(bytes:ByteString)=false
        override fun close(code:Int,reason:String?)=true
        override fun cancel() {}
        fun last()=frames.last { it.optString("type")=="subscribe" }
        fun subscriptions()=frames.count { it.optString("type")=="subscribe" }
    }
    private fun exercise(body:(RemoteRealtime,Socket,(String)->Unit)->Unit) {
        val ins=InstrumentationRegistry.getInstrumentation()
        ins.runOnMainSync {
            val realtime=RemoteRealtime(ins.targetContext) { _,_,_,_ -> }
            val socket=Socket()
            fun set(name:String,value:Any) { RemoteRealtime::class.java.getDeclaredField(name).apply { isAccessible=true }.set(realtime,value) }
            val handle=RemoteRealtime::class.java.getDeclaredMethod("handle",String::class.java).apply { isAccessible=true }
            set("ready",true); set("active",true); set("socket",socket)
            try { body(realtime,socket) { handle.invoke(realtime,it); Unit } }
            finally { realtime.stop() }
        }
    }
    private fun ack(socket:Socket,id:String="s") = JSONObject().put("type","subscribed")
        .put("requestId",socket.last().getString("requestId")).put("catalog",false)
        .put("sessions",org.json.JSONArray().put(JSONObject().put("sessionId",id))).toString()

    @Test fun failedSocketUsesHttpUntilCatalogSubscriptionIsRestored() = exercise { r, socket, handle ->
        val reconnect = RemoteRealtime::class.java.getDeclaredMethod("reconnect", Int::class.javaPrimitiveType,
            Long::class.javaPrimitiveType).apply { isAccessible = true }
        assertFalse(r.needsHttpRecovery)
        reconnect.invoke(r, r.snapshotToken().connectionGeneration, 30_000L)
        assertTrue(r.needsHttpRecovery)
        RemoteRealtime::class.java.getDeclaredField("socket").apply { isAccessible = true }.set(r, socket)
        handle("""{"type":"hello","protocolVersion":1}""")
        val request = socket.last().getString("requestId")
        handle("""{"type":"subscribed","catalog":true,"requestId":"$request"}""")
        assertFalse(r.needsHttpRecovery)
        r.stop()
        assertFalse(r.needsHttpRecovery)
    }

    @Test fun sameCursorResumesOnlyAfterFreshPersistedSnapshotAndAck()=exercise { r,s,handle ->
        r.watchSession("s","42"); handle(ack(s)); assertTrue(r.isWatchingSession("s"))
        val stale=r.snapshotToken()
        handle("""{"type":"resync.required","sessionId":"s","reason":"REPLAY_LIMIT"}""")
        assertFalse(r.isWatchingSession("s"))
        r.watchSession("s","42"); assertEquals(1,s.subscriptions())
        assertFalse(r.watchSessionAfterSnapshot("s","42",stale)); assertEquals(1,s.subscriptions())
        val fresh=r.snapshotToken()
        assertTrue(r.watchSessionAfterSnapshot("s",null,fresh)); assertEquals(1,s.subscriptions())
        assertTrue(r.watchSessionAfterSnapshot("s","42",fresh)); assertEquals(2,s.subscriptions())
        assertFalse(r.isWatchingSession("s")); handle(ack(s)); assertTrue(r.isWatchingSession("s"))
        r.watchSession("s","42"); assertEquals(2,s.subscriptions())
    }
    @Test fun wrongOrMissingTargetAckDoesNotClaimWatching()=exercise { r,s,handle ->
        r.watchSession("s","2"); handle(ack(s,"other")); assertFalse(r.isWatchingSession("s"))
        r.watchSession("s","3")
        handle("""{"type":"subscribed","requestId":"${s.last().getString("requestId")}","catalog":false,"sessions":[]}""")
        assertFalse(r.isWatchingSession("s"))
        r.watchSession("s","4"); handle(ack(s)); assertTrue(r.isWatchingSession("s"))
    }
    @Test fun obsoleteAckAndSnapshotCannotRestoreChangedSession()=exercise { r,s,handle ->
        r.watchSession("s","2"); val oldAck=ack(s); val oldToken=r.snapshotToken()
        r.watchSession("other","2"); handle(oldAck)
        assertFalse(r.isWatchingSession("other"))
        assertFalse(r.watchSessionAfterSnapshot("s","2",oldToken))
        handle(ack(s,"other")); assertTrue(r.isWatchingSession("other"))
    }
    @Test fun failedSubscriptionRequiresFreshSnapshotAndRevocationRejectsOldAck()=exercise { r,s,handle ->
        r.watchSession("s","2"); val oldAck=ack(s); val token=r.snapshotToken()
        handle("""{"type":"error","requestId":"${s.last().getString("requestId")}","code":47008}""")
        handle(oldAck); assertFalse(r.isWatchingSession("s"))
        assertFalse(r.watchSessionAfterSnapshot("s","2",token))
        assertTrue(r.watchSessionAfterSnapshot("s","2",r.snapshotToken()))
        val pendingAck=ack(s)
        handle("""{"type":"resync.required","sessionId":"s","code":47002,"reason":"ACCESS_REVOKED"}""")
        handle(pendingAck); assertFalse(r.isWatchingSession("s"))
        r.stop(); assertFalse(r.watchSessionAfterSnapshot("s","2",token))
    }
    @Test fun independentSubscriptionAckMustIncludeTargetAndFailureRestoresFromSnapshot()=exercise { r,s,handle ->
        val client=RemoteDevicesClient(InstrumentationRegistry.getInstrumentation().targetContext)
        RemoteDevicesClient::class.java.getDeclaredField("controlCapabilities").apply { isAccessible=true }
            .set(client,RemoteControlCapabilities(true,10000,5,setOf("independent_subscriptions_v1")))
        RemoteRealtime::class.java.getDeclaredField("client").apply { isAccessible=true }.set(r,client)
        r.watchSession("s","42")
        assertTrue(s.last().getBoolean("isolateSessions"))
        handle(JSONObject(ack(s,"other")).put("failedSessions",org.json.JSONArray()).toString())
        assertFalse(r.isWatchingSession("s"))
        r.watchSession("s","43")
        handle(JSONObject(ack(s)).put("sessions",org.json.JSONArray()).put("failedSessions",org.json.JSONArray()
            .put(JSONObject().put("sessionId","s").put("code",47015).put("reason","SNAPSHOT_REPLACED"))).toString())
        assertFalse(r.isWatchingSession("s")); val count=s.subscriptions()
        r.watchSession("s","43"); assertEquals(count,s.subscriptions())
        r.watchSessionAfterSnapshot("s","43",r.snapshotToken())
        handle(JSONObject(ack(s)).put("failedSessions",org.json.JSONArray()).toString())
        assertTrue(r.isWatchingSession("s"))
    }

}
