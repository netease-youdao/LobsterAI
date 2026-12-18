package com.youdao.lobsterai

import org.junit.Test
import org.junit.Rule
import org.junit.Assert.*
import org.junit.rules.TemporaryFolder
import kotlinx.coroutines.*
import okhttp3.*
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer
import java.io.File
import java.io.ByteArrayInputStream
import java.net.URL
import java.util.concurrent.atomic.AtomicInteger
import java.util.zip.ZipFile

class FeedbackTest {
    @get:Rule val temporary = TemporaryFolder()
    private val png = byteArrayOf(137.toByte(),80,78,71,13,10,26,10)
    private fun failure(expected: FeedbackError, action: () -> Unit) {
        try { action(); fail("Expected $expected") } catch (error: FeedbackException) { assertEquals(expected, error.reason) }
    }
    private fun draft(logs: Boolean = false) = FeedbackDraft(content = "  A useful report  ", includeLogs = logs)
    @Test fun textAndImageLimitsMatchIos() {
        failure(FeedbackError.INVALID) { FeedbackDraft().validate() }
        draft().copy(content = "a".repeat(10_000)).validate()
        failure(FeedbackError.TEXT) { draft().copy(content = "a".repeat(10_001)).validate() }
        failure(FeedbackError.IMAGE_COUNT) { draft().copy(images = List(11) { FeedbackImage(png,"image/png") }).validate() }
        val full = png.copyOf(FeedbackLimits.IMAGE_BYTES)
        draft().copy(images = listOf(FeedbackImage(full,"image/png"))).validate()
        failure(FeedbackError.IMAGE_SIZE) { draft().copy(images = listOf(FeedbackImage(full.copyOf(full.size+1), "image/png"))).validate() }
        failure(FeedbackError.IMAGE_TOTAL) { draft().copy(images = List(5) { FeedbackImage(full,"image/png") }).validate() }
        failure(FeedbackError.IMAGE_TYPE) { draft().copy(images = listOf(FeedbackImage(png,"image/jpeg"))).validate() }
    }
    @Test fun untrustedImageStreamsAreBounded() {
        failure(FeedbackError.IMAGE_SIZE) { readFeedbackBytes(ByteArrayInputStream(ByteArray(100)), 99, FeedbackError.IMAGE_SIZE) }
        assertEquals(100, readFeedbackBytes(ByteArrayInputStream(ByteArray(100)), 100, FeedbackError.IMAGE_SIZE).size)
    }
    @Test fun emojiTruncationDoesNotSplitSurrogate() {
        assertEquals(9999, feedbackTrimText("a".repeat(9999)+"😀").length)
        assertEquals(10_000, feedbackTrimText("a".repeat(9998)+"😀").length)
    }
    @Test fun requestUsesExactFieldNamesAndAnonymousFilenames() {
        val draft = draft().copy(category = FeedbackCategory.AI_REPORT, images = listOf(FeedbackImage(png,"image/png")))
        val body = feedbackMultipart(draft, "1.2.3", null)
        val buffer = Buffer(); body.writeTo(buffer); val wire = buffer.readUtf8()
        listOf("requestId", "category", "content", "clientVersion", "platform", "includeLogs", "images").forEach {
            assertTrue(wire.contains("name=\"$it\""))
        }
        assertTrue(wire.contains("ai_report")); assertTrue(wire.contains("\r\nandroid\r\n"))
        assertTrue(wire.contains("\r\nA useful report\r\n")); assertTrue(wire.contains("image-1.png"))
        assertFalse(wire.contains("name=\"logs\"")); assertFalse(wire.contains("owner"))
    }
    @Test fun logConsentAndSizeCannotBeBypassed() {
        failure(FeedbackError.INVALID) { feedbackMultipart(draft(true), "1", null) }
        val file = temporary.newFile().canonicalFile
        file.writeBytes(byteArrayOf(80,75,3,4))
        failure(FeedbackError.INVALID) { feedbackMultipart(draft(), "1", file) }
        java.io.RandomAccessFile(file,"rw").use { it.setLength(FeedbackLimits.LOG_BYTES + 1) }
        failure(FeedbackError.LOG_SIZE) { feedbackMultipart(draft(true),"1",file) }
        file.writeText("not zip")
        failure(FeedbackError.LOG_FAILED) { feedbackMultipart(draft(true),"1",file) }
    }
    @Test fun responseRequiresRealPositiveId() {
        assertEquals(8L, FeedbackReceipt.parse(200, "{\"code\":0,\"data\":{\"id\":8}}".toByteArray()).requireId())
        listOf("{}", "{\"code\":0}", "{\"code\":0,\"data\":{\"id\":\"8\"}}", "{\"code\":0,\"data\":{\"id\":0}}", "<html>").forEach {
            failure(FeedbackError.FAILED) { FeedbackReceipt.parse(200,it.toByteArray()).requireId() }
        }
        failure(FeedbackError.RATE) { FeedbackReceipt(429,-1,null).requireId() }
        failure(FeedbackError.LOGIN) { FeedbackReceipt(200,40101,null).requireId() }
    }
    @Test fun authRetryReusesIdenticalRequestAndOnlyRefreshesOnce() = runBlocking {
        val requests = mutableListOf<String>(); val refreshes = mutableListOf<Pair<Boolean,String?>>()
        val client = OkHttpClient.Builder().addInterceptor { chain ->
            val sink=Buffer(); chain.request().body!!.writeTo(sink); requests.add(sink.readUtf8())
            Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1)
                .code(if(requests.size==1) 401 else 200).message("test")
                .body((if(requests.size==1) "{\"code\":401}" else "{\"code\":0,\"data\":{\"id\":23}}")
                    .toResponseBody("application/json".toMediaType())).build()
        }.build()
        val service = FeedbackService(token={ force, rejected -> refreshes.add(force to rejected); if(force) "new-token" else "old-token" },
            isCurrent={true}, exportLogs={error("No consent")}, baseUrl=URL("https://feedback.example"), version="1",client=client)
        assertEquals(23L,service.submit(draft()) {})
        assertEquals(listOf(false to null,true to "old-token"),refreshes)
        assertEquals(2,requests.size); assertEquals(requests[0],requests[1])
    }
    @Test fun networkFailureDoesNotAutomaticallyRetryAndDeletesArchive() = runBlocking {
        val archive = temporary.newFile().canonicalFile.apply { writeBytes(byteArrayOf(80,75,3,4)) }
        val calls=AtomicInteger()
        val client=OkHttpClient.Builder().retryOnConnectionFailure(false).addInterceptor {
            calls.incrementAndGet(); throw java.net.SocketTimeoutException()
        }.build()
        val service=FeedbackService({_,_->"token"},{true},{archive},URL("https://feedback.example"),"1",client)
        try { service.submit(draft(true)) {}; fail() } catch(error: java.net.SocketTimeoutException) { assertEquals(FeedbackError.TIMEOUT, feedbackFailure(error)) }
        assertEquals(1,calls.get()); assertFalse(archive.exists())
    }
    @Test fun changedAccountNeverUploadsAndCleansExport() = runBlocking {
        val archive=temporary.newFile().canonicalFile.apply { writeBytes(byteArrayOf(80,75,3,4)) }
        var current=true
        val service=FeedbackService({_,_->"token"},{current},{current=false;archive},URL("https://feedback.example"),"1")
        try { service.submit(draft(true)) {}; fail() } catch(error: FeedbackException) { assertEquals(FeedbackError.ACCOUNT,error.reason) }
        assertFalse(archive.exists())
    }
    @Test fun repeatedUnauthorizedStopsAfterTwoRequests() = runBlocking {
        val count=AtomicInteger()
        val client=OkHttpClient.Builder().addInterceptor { chain ->
            count.incrementAndGet()
            Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1).code(401).message("test")
                .body("{}".toResponseBody("application/json".toMediaType())).build()
        }.build()
        val service=FeedbackService({_,_->"token"},{true},{error("No logs")},URL("https://feedback.example"),"1",client)
        try { service.submit(draft()) {}; fail() } catch(error: FeedbackException) { assertEquals(FeedbackError.LOGIN,error.reason) }
        assertEquals(2,count.get())
    }
    @Test fun logArchiveIsAllowlistedRotatedAndAccountIsolated() {
        val root=temporary.newFolder().canonicalFile; val exports=temporary.newFolder().canonicalFile
        val store=FeedbackLogStore(root,exports,fileBytes=128)
        store.configure("private-account-a")
        repeat(100) { store.record(DiagnosticEvent.REMOTE_RESPONSE,200) }
        File(root,"credentials.txt").writeText("DO NOT EXPORT")
        val archive=store.export("1.0",35)
        ZipFile(archive).use { zip ->
            val names=zip.entries().asSequence().map{it.name}.toList()
            assertEquals(5,names.size); assertFalse(names.contains("scope")); assertFalse(names.contains("credentials.txt"))
            names.forEach { name ->
                val text=zip.getInputStream(zip.getEntry(name)).bufferedReader().readText()
                assertFalse(text.contains("private-account")); assertFalse(text.contains("DO NOT EXPORT"))
            }
        }
        assertTrue((0..3).all { File(root,"events-$it.log").length()<=128 })
        store.configure("private-account-a")
        assertTrue(File(root,"events-0.log").exists())
        store.configure("private-account-b")
        assertFalse(File(root,"events-0.log").exists()); assertFalse(archive.exists())
        store.record(DiagnosticEvent.APP_STARTED)
        store.configure(null)
        assertTrue(root.listFiles()!!.isEmpty())
        failure(FeedbackError.LOG_FAILED) { store.export("1",35) }
    }
    @Test fun logRetentionExpiresOldFiles() {
        val root=temporary.newFolder().canonicalFile
        val store=FeedbackLogStore(root,temporary.newFolder().canonicalFile)
        store.configure("account")
        val old=File(root,"events-2.log").apply { writeText("old"); setLastModified(1) }
        store.record(DiagnosticEvent.APP_STARTED)
        assertFalse(old.exists())
    }
    @Test fun aliasedAppDirectoryExportsEventsAndBuildsMultipart() {
        val root = temporary.newFolder().canonicalFile
        val alias = File(temporary.root, "app-alias")
        java.nio.file.Files.createSymbolicLink(alias.toPath(), root.toPath())
        val store = FeedbackLogStore(File(alias, "logs"), File(alias, "exports"))
        store.configure("account")
        store.record(DiagnosticEvent.FEEDBACK_OPENED)
        val archive = store.export("1", 35)
        assertEquals(archive.absolutePath, archive.canonicalPath)
        ZipFile(archive).use { zip ->
            val entry = zip.getEntry("events-0.log")
            assertNotNull(entry)
            assertTrue(zip.getInputStream(entry).bufferedReader().use { it.readText() }.contains("event=feedback_opened"))
        }
        val buffer = Buffer()
        feedbackMultipart(draft(true), "1", archive).writeTo(buffer)
        assertTrue(buffer.readUtf8().contains("filename=\"diagnostics.zip\""))
    }
    @Test fun linkedEventFileIsStillExcludedFromArchive() {
        val root = temporary.newFolder().canonicalFile
        val store = FeedbackLogStore(root, temporary.newFolder())
        store.configure("account")
        val unrelated = temporary.newFile().canonicalFile.apply { writeText("DO NOT EXPORT") }
        java.nio.file.Files.createSymbolicLink(File(root, "events-0.log").toPath(), unrelated.toPath())
        ZipFile(store.export("1", 35)).use { zip ->
            assertEquals(listOf("manifest.txt"), zip.entries().asSequence().map { it.name }.toList())
        }
    }
    @Test fun aliasedDirectoryPreservesExistingLogsAndAccountCleanup() {
        val root = temporary.newFolder().canonicalFile
        val logs = File(root, "logs")
        val exports = File(root, "exports")
        val original = FeedbackLogStore(logs, exports, fileBytes = 128)
        original.configure("account-a")
        repeat(30) { original.record(DiagnosticEvent.REMOTE_RESPONSE, 200) }
        val marker = File(logs, "scope").readText()
        val originalEvents = File(logs, "events-0.log").readText()
        val oldArchive = original.export("1", 35)
        val alias = File(temporary.root, "existing-app-alias")
        java.nio.file.Files.createSymbolicLink(alias.toPath(), root.toPath())
        val reopened = FeedbackLogStore(File(alias, "logs"), File(alias, "exports"), fileBytes = 128)
        reopened.configure("account-a")
        assertEquals(marker, File(logs, "scope").readText())
        assertEquals(originalEvents, File(logs, "events-0.log").readText())
        assertTrue(oldArchive.exists())
        repeat(30) { reopened.record(DiagnosticEvent.FEEDBACK_OPENED) }
        val newArchive = reopened.export("1", 35)
        ZipFile(newArchive).use { zip ->
            assertEquals(5, zip.size())
            (0..3).forEach { assertTrue(zip.getEntry("events-$it.log").size in 1..128) }
        }
        reopened.configure("account-b")
        assertFalse(oldArchive.exists())
        assertFalse(newArchive.exists())
        assertTrue((0..3).none { File(logs, "events-$it.log").exists() })
        reopened.record(DiagnosticEvent.APP_STARTED)
        reopened.configure(null)
        assertTrue(logs.listFiles()!!.isEmpty())
        failure(FeedbackError.LOG_FAILED) { reopened.export("1", 35) }
    }
    @Test fun feedbackNavigationMatchesOtherProfilePages() {
        assertEquals(PageMotion.FORWARD,PageTransitionPolicy.resolve("PROFILE","PROFILE_FEEDBACK"))
        assertEquals(PageMotion.BACK,PageTransitionPolicy.resolve("PROFILE_FEEDBACK","PROFILE"))
    }
    @Test fun cancellationDeletesExportWithoutRetry() = runBlocking {
        val archive=temporary.newFile().canonicalFile.apply { writeBytes(byteArrayOf(80,75,3,4)) }
        val started=java.util.concurrent.CountDownLatch(1)
        val release=java.util.concurrent.CountDownLatch(1)
        val client=OkHttpClient.Builder().retryOnConnectionFailure(false).addInterceptor { chain ->
            started.countDown();release.await(3,java.util.concurrent.TimeUnit.SECONDS)
            Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1).code(200).message("test")
                .body("{\"code\":0,\"data\":{\"id\":1}}".toResponseBody("application/json".toMediaType())).build()
        }.build()
        val service=FeedbackService({_,_->"token"},{true},{archive},URL("https://feedback.example"),"1",client)
        val job=launch(Dispatchers.Default) { service.submit(draft(true)) {} }
        try {
            assertTrue(started.await(3,java.util.concurrent.TimeUnit.SECONDS))
            job.cancelAndJoin()
            assertFalse(archive.exists())
        } finally {release.countDown();job.cancelAndJoin()}
    }
    @Test fun blankTokenNeverExportsOrUploads() = runBlocking {
        val service=FeedbackService({_,_->" "},{true},{error("Must not export")},URL("https://feedback.example"),"1")
        try {service.submit(draft(true)) {};fail()} catch(error:FeedbackException) {assertEquals(FeedbackError.LOGIN,error.reason)}
    }

}
