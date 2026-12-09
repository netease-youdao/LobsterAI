package com.youdao.lobsterai

import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.runBlocking
import okhttp3.*
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.io.File

class CloudFilesDeviceTest {
    private val token = "mock.eyJzdWIiOiJmaXh0dXJlIn0.mock"
    private fun api(handler: (Request) -> Response): CloudApi {
        val http = OkHttpClient.Builder().addInterceptor { handler(it.request()) }.build()
        return CloudApi(AppConfiguration.capture(), { true }, { _, _ -> token }, http)
    }
    private fun Request.reply(value: JSONObject) = Response.Builder().request(this).protocol(Protocol.HTTP_1_1)
        .code(200).message("OK").body(cloudObject("code" to 0, "data" to value).toString().toResponseBody()).build()
    private suspend fun configure(api: CloudApi) {
        api.json("capabilities"); api.environment = "contract-test"
    }
    @Test fun stagedPartsUsePerPartHashAndTurnOnlyReceivesTheThreeContractFields() = runBlocking {
        val bytes = "123456789".toByteArray()
        val hash = bytes.cloudHash()
        val parts = mutableListOf<Int>()
        val ready = cloudObject("uploadId" to "u1","uploadStatus" to "ready","asset" to cloudObject("assetId" to "a1",
            "version" to "1","sha256" to hash,"fileName" to "test.txt","mimeType" to "text/plain","sizeBytes" to "9"))
        val api = api { request ->
            val path = request.url.encodedPath
            val buffer = Buffer()
            request.body?.writeTo(buffer)
            val data = when {
                path.endsWith("/capabilities") -> JSONObject()
                path.endsWith("/uploads") -> {
                    val intent = JSONObject(buffer.readUtf8())
                    assertEquals(hash,intent.getString("sha256")); assertEquals("9",intent.getString("sizeBytes"))
                    cloudObject("uploadId" to "u1","uploadStatus" to "uploading","partBytes" to 5,
                        "partCount" to 2, "missingParts" to JSONArray(listOf(1,2)))
                }
                path.contains("/parts/") -> {
                    val n = path.substringAfterLast('/').toInt(); parts.add(n)
                    val chunk = buffer.readByteArray()
                    assertArrayEquals(if (n == 1) bytes.copyOfRange(0,5) else bytes.copyOfRange(5,9),chunk)
                    assertEquals(chunk.cloudHash(),request.header("X-Content-SHA256"))
                    cloudObject("partNo" to n,"received" to true,"uploadId" to "u1","sha256" to chunk.cloudHash())
                }
                path.endsWith("/complete") -> { assertEquals(hash,JSONObject(buffer.readUtf8()).getString("sha256")); ready }
                else -> ready
            }
            request.reply(data)
        }
        configure(api)
        val bound = api.upload(CloudUploadFile(RemoteUploadInput("test.txt", "text/plain", bytes, false)),cloudUuid(),cloudUuid(),cloudUuid())
        assertEquals(listOf(1,2),parts); assertEquals(setOf("assetId","version","sha256"),bound.keys().asSequence().toSet())
    }
    @Test fun diskStagingAccepts200MiBAndRejectsOneExtraByteWithoutLeakingTheCopy() = runBlocking {
        val context = androidx.test.platform.app.InstrumentationRegistry.getInstrumentation().targetContext
        val directory = java.io.File(context.cacheDir, cloudUuid()).apply { mkdir() }
        val limit = 200L * 1024 * 1024
        val input = java.io.File(directory, "source.txt")
        try {
            java.io.RandomAccessFile(input, "rw").use { it.setLength(limit); it.seek(limit - 1); it.write(73) }
            input.inputStream().use { CloudUploadFile.stage(input.name, "text/plain", it, directory, limit) }.use {
                assertEquals(limit, it.size)
                assertArrayEquals(byteArrayOf(0, 73), it.part(limit - 2, 2))
            }
            java.io.RandomAccessFile(input, "rw").use { it.setLength(limit + 1) }
            assertTrue(runCatching {
                input.inputStream().use { CloudUploadFile.stage(input.name, "text/plain", it, directory, limit) }.close()
            }.exceptionOrNull() is IllegalArgumentException)
            assertEquals(listOf(input.name), directory.list()?.toList())
        } finally { directory.deleteRecursively() }
    }

    @Test fun versionedDownloadsValidateRangeEntityTagSizeAndContentHash() = runBlocking {
        val bytes = ByteArray(1_048_582) { (it and 127).toByte() }
        val hash = bytes.cloudHash()
        val tag = "\"" + hash + "\""
        var wrongTag = false
        var calls = 0
        val api = api { req ->
            if (req.url.encodedPath.endsWith("/capabilities")) req.reply(JSONObject()) else {
                assertTrue(req.url.encodedPath.endsWith("/tasks/t1/artifacts/a1/versions/2/content"))
                assertEquals("contract-test", req.header("X-Cloud-Environment-Id"))
                val range = req.header("Range")!!.substringAfter('=').split('-')
                val start = range.first().toInt()
                val end = range.last().toInt()
                calls++
                assertEquals(if (start == 0) null else tag,req.header("If-Range"))
                Response.Builder().request(req).protocol(Protocol.HTTP_1_1).code(206).message("Partial Content")
                    .header("ETag", if (wrongTag) "\"changed\"" else tag)
                    .header("Content-Range","bytes " + start + "-" + end + "/" + bytes.size)
                    .body(bytes.copyOfRange(start,end+1).toResponseBody()).build()
            }
        }
        configure(api)
        val file = File(InstrumentationRegistry.getInstrumentation().targetContext.cacheDir, cloudUuid() + ".bin")
        try {
            api.download("tasks/t1/artifacts/a1/versions/2/content",bytes.size.toLong(),hash,file)
            assertEquals(2,calls); assertArrayEquals(bytes,file.readBytes())
            val cache = File(file.parentFile, cloudUuid())
            try {
                val path = "tasks/t1/artifacts/a1/versions/2/content"
                val first = api.cachedArtifact(cache, path, "report.bin", bytes.size.toLong(), hash)
                assertEquals(4, calls)
                assertEquals(first, api.cachedArtifact(cache, path, "report.bin", bytes.size.toLong(), hash))
                assertEquals(4, calls)
                first.writeBytes(ByteArray(bytes.size))
                assertArrayEquals(bytes, api.cachedArtifact(cache, path, "report.bin", bytes.size.toLong(), hash).readBytes())
                assertEquals(6, calls)
            } finally { cache.deleteRecursively() }
            wrongTag = true
            assertTrue(runCatching { api.download("tasks/t1/artifacts/a1/versions/2/content",bytes.size.toLong(),hash,file) }.isFailure)
            assertFalse(file.exists())
        } finally { file.delete() }
    }
}
