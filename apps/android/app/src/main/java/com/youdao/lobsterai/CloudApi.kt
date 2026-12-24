package com.youdao.lobsterai

import android.util.Log
import kotlinx.coroutines.*
import okhttp3.*
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.security.MessageDigest
import java.util.UUID
import java.util.concurrent.TimeUnit

internal fun cloudObject(vararg pairs: Pair<String, Any?>) = JSONObject().apply { pairs.forEach { (k, v) -> if (v != null) put(k, v) } }
internal fun JSONObject.field(key: String): String? = if (isNull(key)) null else getString(key).takeIf { it.isNotBlank() }
internal fun JSONObject.cloudRows(key: String): List<JSONObject> = optJSONArray(key)?.let { a -> (0 until a.length()).map(a::getJSONObject) }.orEmpty()
private val cloudIdPattern = Regex("[A-Za-z0-9_-]{1,64}")
internal fun cloudId(raw: String): String = raw.also { require(it.matches(cloudIdPattern)) }
internal fun cloudUuid() = UUID.randomUUID().toString()
internal fun ByteArray.cloudHash() = MessageDigest.getInstance("SHA-256").digest(this).joinToString("") { "%02x".format(it) }
/** Immutable snapshot used for retries and random-access multipart reads. */
internal class CloudUploadFile private constructor(val fileName: String, val mimeType: String, val size: Long,
    val hash: String, private val bytes: ByteArray?, private val temp: File?) : java.io.Closeable {
    constructor(input: RemoteUploadInput) : this(input.fileName, input.mimeType, input.bytes.size.toLong(),
        input.bytes.cloudHash(), input.bytes, null)

    suspend fun part(offset: Long, count: Int): ByteArray = withContext(Dispatchers.IO) {
        bytes?.copyOfRange(offset.toInt(), offset.toInt() + count) ?: ByteArray(count).also { chunk ->
            java.io.RandomAccessFile(requireNotNull(temp), "r").use { it.seek(offset); it.readFully(chunk) }
        }
    }
    override fun close() { temp?.delete() }

    companion object {
        fun stage(name: String, mime: String, input: java.io.InputStream, directory: File, limit: Long): CloudUploadFile {
            val path = File.createTempFile("cloud-input-", ".tmp", directory)
            try {
                val digest = MessageDigest.getInstance("SHA-256")
                var size = 0L
                path.outputStream().use { out ->
                    val buffer = ByteArray(65536)
                    while (true) {
                        val n = input.read(buffer)
                        if (n < 0) break
                        size += n
                        require(size <= limit) { "附件数量或大小超过限制" }
                        digest.update(buffer, 0, n)
                        out.write(buffer, 0, n)
                    }
                }
                require(size > 0) { "无法读取所选附件，请重新选择。" }
                return CloudUploadFile(name, mime, size, digest.digest().joinToString("") { "%02x".format(it) }, null, path)
            } catch (error: Throwable) {
                path.delete()
                throw error
            }
        }
    }
}

private const val RUN_BUDGET_EXCEEDED = "RUN_BUDGET_EXCEEDED"
private const val EXTERNAL_RESULT_UNCONFIRMED = "EXTERNAL_RESULT_UNCONFIRMED"
private const val TOOL_OUTCOME_UNKNOWN = "TOOL_OUTCOME_UNKNOWN"
private const val RECOVERY_DEPENDENCY_UNAVAILABLE = "RECOVERY_DEPENDENCY_UNAVAILABLE"

internal data class CloudRunFailure(val code: String?, val message: String?, val businessCode: Int?, val runId: String? = null) {
    val isExecutionBudgetExceeded get() = code == RUN_BUDGET_EXCEEDED

    fun displayMessage(translate: (String) -> String): String = when {
        isExecutionBudgetExceeded -> translate("本轮执行时间已用完。")
        !message.isNullOrBlank() -> message
        code == EXTERNAL_RESULT_UNCONFIRMED -> translate("本次回复未能完整保存。")
        code == TOOL_OUTCOME_UNKNOWN -> translate("写入结果未能确认。")
        else -> translate("执行失败")
    }

    val personalCredits get() = when (businessCode) {
        40201, 40202 -> true
        null -> code in setOf("FREE_QUOTA_EXCEEDED", "MONTHLY_QUOTA_EXCEEDED")
        else -> false
    }
    val billing get() = personalCredits || businessCode in setOf(41606, 41607, 41608, 50203) ||
        code in setOf("ENTERPRISE_MEMBER_QUOTA_EXCEEDED", "ENTERPRISE_POOL_EXCEEDED", "ENTERPRISE_CREDITS_EXPIRED",
            "UPSTREAM_BALANCE_INSUFFICIENT", "BILLING_CONTEXT_DENIED")
}

internal fun JSONObject.runDisplayError(): JSONObject? {
    val error = optJSONObject("error")
    val status = field("status")
    val reason = field("reason")
    if (status == "failed" && reason == RUN_BUDGET_EXCEEDED &&
        error?.field("code") != RUN_BUDGET_EXCEEDED) {
        return cloudObject("code" to RUN_BUDGET_EXCEEDED, "businessCode" to error?.opt("businessCode"))
    }
    if (error != null) return error
    if (status == "failed" && reason in setOf(EXTERNAL_RESULT_UNCONFIRMED, TOOL_OUTCOME_UNKNOWN)) {
        return cloudObject("code" to reason)
    }
    return null
}

internal fun JSONObject.cloudRecoveryHint(
    translate: (String) -> String,
    now: java.time.Instant = java.time.Instant.now(),
): String? {
    val recovery = optJSONObject("recovery") ?: return null
    val checkError = recovery.optJSONObject("checkError")
    if (checkError?.field("code") == RECOVERY_DEPENDENCY_UNAVAILABLE) {
        val message = checkError.field("message")?.trim()
        return if (!message.isNullOrEmpty()) message else translate("核对服务暂不可用，正在等待恢复。")
    }
    val until = recovery.field("effectCheckUntil")?.let {
        runCatching { java.time.OffsetDateTime.parse(it).toInstant() }.getOrNull()
            ?: runCatching { java.time.Instant.parse(it) }.getOrNull()
    }
    if (until != null) {
        val remainingSeconds = java.time.Duration.between(now, until).seconds
        if (remainingSeconds > 0) {
            val minutes = maxOf(1L, (remainingSeconds + 59L) / 60L)
            return translate("预计最多约 %d 分钟内完成核对").format(minutes)
        }
    }
    return null
}

internal fun JSONObject.runFailure() = runDisplayError()?.let {
    CloudRunFailure(it.field("code"), it.field("message"), it.opt("businessCode")?.toString()?.toIntOrNull())
}

internal fun JSONObject.runFailureNotice(): CloudRunFailure? {
    val failure = runFailure() ?: if (field("status") == "failed") CloudRunFailure(null, null, null) else return null
    return failure.copy(runId = (opt("id") as? String)?.takeIf(cloudIdPattern::matches))
}

private fun cloudFailure(status: Int, envelope: JSONObject?): CloudFailure {
    val data = envelope?.optJSONObject("data")
    return CloudFailure(status, envelope?.optInt("code", -1) ?: -1, data?.field("reason"), data?.runFailure(), data?.field("diagnosticId"), data?.field("requestId"),
        data?.opt("retryable") as? Boolean, data?.field("retryAfterMs")?.toLongOrNull(), data?.field("field"))
}

internal class CloudFailure(val status: Int, val code: Int, val reason: String? = null,
    val failure: CloudRunFailure? = null, val diagnosticId: String? = null, val requestId: String? = null,
    val retryable: Boolean? = null, val retryAfterMs: Long? = null, val field: String? = null) : IOException(failure?.message ?: when (status) {
    401, 403 -> "当前账号无法访问这项云端服务"
    404, 410 -> "内容已更新，请刷新后重试"
    409, 412 -> "任务状态已变化，请刷新后重试"
    413 -> "附件超过大小限制"
    429 -> "操作过于频繁，请稍后重试"
    else -> "云端服务暂不可用，请稍后重试"
})

private val cloudTurnPath = Regex("/api/cloud/v1/tasks(?:/[A-Za-z0-9_-]+/runs)?")

internal fun Request.authenticatedCloudRequest(access: String, scope: EnvironmentScope, owner: String?, attribution: TaskAttribution?): Request {
    val builder = newBuilder().url(businessUrl(url)).header("Authorization", "Bearer $access").header("X-Request-ID", cloudUuid())
    if (attribution != null && method == "POST" && cloudTurnPath.matches(url.encodedPath)) {
        attribution.installationId(scope, owner)?.let { builder.header(AndroidAttribution.INSTALLATION_HEADER, it) }
    }
    return builder.build()
}

internal class CloudApi(val scope: EnvironmentScope, val current: () -> Boolean, val token: (Boolean, String?) -> String, private val http: OkHttpClient = client,
                        val sockets: WebSocket.Factory = http, private val owner: String? = null) {
    companion object {
        val client = OkHttpClient.Builder().followRedirects(false).followSslRedirects(false)
            .callTimeout(60, TimeUnit.SECONDS).build()
    }
    @Volatile var identity: String? = null; private set
    private fun identityOf(jwt: String): String {
        val parts = jwt.split('.')
        require(parts.size == 3)
        val raw = android.util.Base64.decode(parts[1], android.util.Base64.URL_SAFE or android.util.Base64.NO_WRAP or android.util.Base64.NO_PADDING)
        val claims = JSONObject(String(raw, Charsets.UTF_8))
        val mode = claims.field("accountMode") ?: "personal"
        return JSONArray(listOf(claims.getString("sub"), mode, if (mode == "enterprise") claims.getString("enterpriseId") else "")).toString()
    }
    @Volatile var environment: String? = null
    fun checkScope() { scope.requireCurrent(); if (!current()) throw CancellationException("Account changed") }
    private suspend fun <T> exchange(path: String, query: Map<String, String>, body: RequestBody?, method: String,
        hash: String?, range: String? = null, ifRange: String? = null, errorContractV2: Boolean = false,
        imageGeneration: Boolean = true, attribution: TaskAttribution? = null,
        // Bind before dispatch. An account or workspace switch while enqueued must not retarget a pending write.
        startedIdentity: String? = identity, startedEnvironment: String? = environment,
        read: (Response) -> T): T = withContext(Dispatchers.IO) {
        checkScope()
        val url = scope.apiBaseUrl.toString().toHttpUrl().newBuilder()
            .addPathSegments("api/cloud/v1").apply {
                path.split('/').forEach { addPathSegment(cloudId(it)) }
                query.forEach { (k, v) -> addQueryParameter(k, v) }
            }.build()
        val builder = Request.Builder().url(url).header("Cache-Control", "no-store")
            .header("X-LobsterAI-Client-Capabilities", if (imageGeneration) "cloud-model-presets-v1,cloud-image-generation-v1" else "cloud-model-presets-v1")
            .header("Accept-Language", L10n.languageTag).method(method, body)
        if (path != "capabilities") builder.header("X-Cloud-Environment-Id", checkNotNull(startedEnvironment))
        if (errorContractV2) builder.header("X-Cloud-Error-Contract", "2")
        range?.let { builder.header("Range", it) }; ifRange?.let { builder.header("If-Range", it) }
        hash?.let { builder.header("X-Content-SHA256", it) }
        val baseRequest = builder.build()
        var access = token(false, null)
        for (attempt in 0..1) {
            checkScope(); ensureActive()
            val actor = identityOf(access)
            if (path != "capabilities" && (startedIdentity != actor || identity != actor || startedEnvironment != environment)) throw CloudFailure(410, 48017)
            val request = baseRequest.authenticatedCloudRequest(access, scope, owner, attribution)
            val result = http.newCall(request).execute().use { response ->
                checkScope(); ensureActive()
                if (BuildConfig.DEBUG) Log.d("LobsterCloud", "http resource=" + path.substringBefore('/') + " status=" + response.code)
                if (response.code == 401 && attempt == 0) return@use null
                if (!response.isSuccessful) {
                    val header = runCatching { JSONObject(response.peekBody(65536).string()) }.getOrNull()
                    throw cloudFailure(response.code, header)
                }
                if (path != "capabilities" && (identity != actor || environment != startedEnvironment)) throw CloudFailure(410, 48017)
                read(response).also { if (path == "capabilities") identity = actor }
            }
            if (result != null) { checkScope(); ensureActive(); return@withContext result }
            access = token(true, access)
        }
        throw CloudFailure(401, -1)
    }
    suspend fun json(path: String, body: JSONObject? = null, query: Map<String, String> = emptyMap(), errorContractV2: Boolean = false,
        imageGeneration: Boolean = true, attribution: TaskAttribution? = null): JSONObject =
        exchange(path, query, body?.toString()?.toRequestBody("application/json".toMediaType()),
            if (body == null) "GET" else "POST", null, errorContractV2 = errorContractV2, imageGeneration = imageGeneration,
            attribution = attribution, read = ::decode)
    private fun decode(response: Response): JSONObject {
        val body = checkNotNull(response.body)
        val source = body.source()
        require(!source.request(8L * 1024 * 1024 + 1))
        val envelope = JSONObject(source.readUtf8())
        if (envelope.getInt("code") != 0) throw cloudFailure(response.code, envelope)
        return envelope.getJSONObject("data")
    }
    suspend fun upload(file: CloudUploadFile, draft: String, createId: String, completeId: String,
        target: JSONObject? = null, onUploadId: (String) -> Unit = {}): JSONObject {
        val hash = file.hash
        var state = json("assets/uploads", cloudObject("fileName" to file.fileName, "mimeType" to file.mimeType,
            "sizeBytes" to file.size.toString(), "sha256" to hash, "draftId" to draft, "requestId" to createId, "target" to target))
        val uploadId = cloudId(state.getString("uploadId"))
        onUploadId(uploadId)
        val route = "assets/uploads/" + uploadId
        repeat(120) {
            when (state.getString("uploadStatus")) {
                "ready" -> return state.getJSONObject("asset").let { asset ->
                    require(asset.getString("sha256") == hash)
                    cloudObject("assetId" to asset.getString("assetId"), "version" to asset.getString("version"), "sha256" to hash)
                }
                "uploading" -> state.optJSONArray("missingParts")?.let { missing ->
                    val size = state.getInt("partBytes")
                    require(size in 1..16777216 && state.getLong("partCount") == (file.size - 1) / size + 1)
                    for (index in 0 until missing.length()) {
                        val n = missing.getInt(index)
                        require(n in 1..state.getInt("partCount"))
                        val from = (n - 1L) * size
                        val chunk = file.part(from, minOf(size.toLong(), file.size - from).toInt())
                        val checksum = chunk.cloudHash()
                        val receipt = exchange(route + "/parts/" + n, emptyMap(), chunk.toRequestBody("application/octet-stream".toMediaType()),
                            "PUT", checksum, read = ::decode)
                        require(receipt.getBoolean("received") && receipt.getString("uploadId") == uploadId && receipt.getString("sha256") == checksum && receipt.getInt("partNo") == n)
                    }
                    json(route + "/complete", cloudObject("requestId" to completeId, "sha256" to hash))
                }
                "verifying" -> Unit
                else -> throw IOException("附件上传失败，请重新选择")
            }
            delay(500)
            state = json(route)
        }
        throw IOException("附件仍在校验，请稍后重试")
    }
    suspend fun messageContent(task: String, message: String, ref: JSONObject): JSONObject {
        val path = "tasks/" + cloudId(task) + "/messages/" + cloudId(message) + "/content"
        val uri = java.net.URI(ref.getString("url"))
        require(uri.scheme == null && uri.rawAuthority == null && uri.rawPath == "/api/cloud/v1/" + path && uri.fragment == null)
        val query = ("https://localhost" + uri.toASCIIString()).toHttpUrl()
        val size = ref.getLong("sizeBytes")
        require(size in 1..(8L * 1024 * 1024))
        return exchange(path, query.queryParameterNames.associateWith { checkNotNull(query.queryParameter(it)) },
            null, "GET", null) { response ->
            val body = checkNotNull(response.body)
            require(!body.source().request(size + 1))
            val data = body.source().readByteArray()
            require(data.size.toLong() == size && data.cloudHash() == ref.getString("sha256"))
            JSONObject(data.toString(Charsets.UTF_8))
        }
    }
    suspend fun toolContent(task: String, run: String, call: String, revision: String, part: String, ref: JSONObject): String {
        require(part in setOf("input", "output") && revision.toLongOrNull() != null)
        val path = "tasks/" + cloudId(task) + "/runs/" + cloudId(run) + "/tools/" + cloudId(call) + "/" + part + "/content"
        val expectedUrl = "/api/cloud/v1/" + path + "?revision=" + revision
        require(ref.field("url") == expectedUrl && ref.field("version") == revision && ref.field("format") == "text")
        val size = ref.getLong("sizeBytes")
        require(size in 1..(16L * 1024 * 1024))
        return exchange(path, mapOf("revision" to revision), null, "GET", null) { response ->
            val body = checkNotNull(response.body)
            require(!body.source().request(size + 1))
            val data = body.source().readByteArray()
            require(data.size.toLong() == size && data.cloudHash() == ref.getString("sha256"))
            data.toString(Charsets.UTF_8)
        }
    }
    suspend fun cachedArtifact(root: File, path: String, name: String, size: Long, hash: String, progress: ((Int) -> Unit)? = null): File = withContext(Dispatchers.IO) {
        checkScope()
        require(name.isNotBlank() && name !in setOf(".", "..") && name == File(name).name)
        val owner = requireNotNull(identity)
        val env = requireNotNull(environment)
        val key = JSONArray(listOf(scope.apiBaseUrl.toString(), owner, env, path, size.toString(), hash)).toString().toByteArray().cloudHash()
        val folder = File(root, key).apply { mkdirs() }
        val file = File(folder, name)
        fun checkOwner() {
            checkScope()
            if (identity != owner || environment != env) throw CancellationException("Account changed")
        }
        if (file.isFile && file.length() == size) {
            val digest = MessageDigest.getInstance("SHA-256")
            file.inputStream().use { input ->
                val buffer = ByteArray(65536)
                while (true) {
                    ensureActive()
                    val count = input.read(buffer)
                    if (count < 0) break
                    digest.update(buffer, 0, count)
                }
            }
            if (digest.digest().joinToString("") { "%02x".format(it) } == hash) {
                checkOwner()
                return@withContext file
            }
        }
        val temp = File.createTempFile(".part-", ".tmp", folder)
        try {
            download(path, size, hash, temp, progress)
            checkOwner()
            check(temp.renameTo(file))
            file
        } finally { temp.delete() }
    }

    suspend fun download(path: String, size: Long, hash: String, destination: File, progress: ((Int) -> Unit)? = null): File = withContext(Dispatchers.IO) {
        require(size in 0..(256L * 1024 * 1024) && hash.matches(Regex("[0-9a-f]{64}")))
        val etag = "\"" + hash + "\""
        val digest = MessageDigest.getInstance("SHA-256")
        var offset = 0L
        var retries = 0
        try {
            var lastPercent = -1
            do {
                val end = minOf(size, offset + 1_048_576) - 1
                try {
                    val next = exchange(path, emptyMap(), null, "GET", null,
                        if (size == 0L) null else "bytes=" + offset + "-" + end, if (offset == 0L) null else etag) { response ->
                        require(response.header("ETag") == etag)
                        val partial = response.code == 206
                        if (partial) require(response.header("Content-Range") == "bytes " + offset + "-" + end + "/" + size)
                        else require(response.code == 200)
                        val start = if (partial) offset else 0L
                        val expected = if (partial) end + 1 else size
                        if (start == 0L) digest.reset()
                        java.io.RandomAccessFile(destination, "rw").use { out ->
                            out.setLength(start); out.seek(start)
                            val input = checkNotNull(response.body).byteStream()
                            val buffer = ByteArray(65536)
                            while (true) {
                                ensureActive(); checkScope()
                                val n = input.read(buffer); if (n < 0) break
                                require(out.filePointer + n <= expected)
                                out.write(buffer, 0, n)
                                if (progress != null && size > 0) {
                                    val percent = (out.filePointer * 100 / size).toInt().coerceIn(1, 99)
                                    if (percent != lastPercent) { lastPercent = percent; progress(percent) }
                                }
                            }
                            require(out.filePointer == expected)
                            out.seek(start)
                            while (out.filePointer < expected) {
                                val n = out.read(buffer); require(n > 0); digest.update(buffer, 0, n)
                            }
                        }
                        expected
                    }
                    offset = next; retries = 0
                } catch (e: IOException) {
                    if (e is CloudFailure && e.status < 500 || retries++ >= 2) throw e
                    delay(300L * retries); continue
                }
            } while (offset < size)
            require(digest.digest().joinToString("") { "%02x".format(it) } == hash)
            destination
        } catch (e: Exception) { destination.delete(); throw e }
    }
}
