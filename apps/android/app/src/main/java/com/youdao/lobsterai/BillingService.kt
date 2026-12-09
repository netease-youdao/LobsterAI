package com.youdao.lobsterai

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import okhttp3.Call
import okhttp3.Callback
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.Response
import okio.BufferedSink
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject
import java.io.IOException
import java.math.BigDecimal
import java.math.RoundingMode
import java.util.concurrent.TimeUnit
import okhttp3.HttpUrl.Companion.toHttpUrl

internal data class BillOrder(val id: String, val amount: BigDecimal, val name: String?,
    val date: String?, val status: String?, val invoiceNo: String?) {
    val eligible get() = status == null && invoiceNo == null
}

internal fun invoiceAmount(orders: List<BillOrder>): BigDecimal =
    orders.singleOrNull()?.amount ?: orders.sumOf { it.amount.abs() }

internal fun billMoney(value: BigDecimal): String {
    val format = java.text.DecimalFormat("¥#,##0.00;-¥#,##0.00", java.text.DecimalFormatSymbols(java.util.Locale.US))
    format.roundingMode = RoundingMode.HALF_EVEN
    return format.format(value)
}

internal fun billStatus(status: String?) = when (status) {
    null -> "unissued"
    "pending", "issuing" -> "processing"
    "issued", "failed" -> status
    else -> "unknown"
}

internal data class InvoiceDraft(val enterprise: Boolean = false, val special: Boolean = false,
    val name: String = "", val tax: String = "", val email: String = "") {
    companion object {
        const val LIMIT = 50
        private val taxPattern = Regex("[a-zA-Z0-9]{15,20}")
        private val emailPattern = Regex("[A-Za-z0-9+_.-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}")
    }
    fun errors(): Map<String, String> = buildMap {
        if (name.isBlank()) put("header", if (enterprise) "companyHint" else "nameHint")
        else if (name.length > 200) put("header", "nameTooLong")
        if (enterprise && tax.isBlank()) put("tax", "taxRequired")
        else if (enterprise && !taxPattern.matches(tax.trim())) put("tax", "invalid.tax")
        if (email.isBlank()) put("email", "emailHint")
        else if (!emailPattern.matches(email.trim())) put("email", "invalid.email")
    }

    fun payload(orders: List<BillOrder>): JSONObject {
        require(errors().isEmpty())
        require(orders.size in 1..LIMIT && orders.all { it.eligible } && orders.distinctBy { it.id }.size == orders.size)
        return JSONObject().put("orderNos", JSONArray(orders.map { it.id }))
            .put("invoiceType", if (enterprise && special) "special" else "ordinary")
            .put("headerType", if (enterprise) "enterprise" else "personal")
            .put("headerName", name.trim()).put("email", email.trim())
            .apply { if (enterprise) put("taxNumber", tax.trim().uppercase(java.util.Locale.ROOT)) }
    }
}

internal data class BillDetail(val invoiceNo: String, val status: String, val amount: BigDecimal,
    val headerType: String, val invoiceType: String, val name: String, val tax: String?,
    val email: String, val reason: String?)

internal interface BillingApi {
    suspend fun orders(): List<BillOrder>
    suspend fun detail(id: String): BillDetail
    suspend fun submit(orders: List<BillOrder>, draft: InvoiceDraft)
}

private fun JSONObject.optional(key: String) = if (isNull(key)) null else getString(key)
private fun JSONObject.decimal(key: String) = get(key).toString().toBigDecimal()

internal class BillingService(
    private val environment: EnvironmentScope,
    private val isCurrent: () -> Boolean,
    private val token: (Boolean, String?) -> String,
    private val client: OkHttpClient = sharedClient,
) : BillingApi {
    companion object {
        private val sharedClient = OkHttpClient.Builder().connectTimeout(20, TimeUnit.SECONDS)
            .callTimeout(35, TimeUnit.SECONDS).retryOnConnectionFailure(false)
            .followRedirects(false).followSslRedirects(false).build()
    }

    override suspend fun orders(): List<BillOrder> {
        val list = request("billing") as? JSONArray ?: throw JSONException("Invalid billing list")
        return List(list.length()) { index ->
            with(list.getJSONObject(index)) {
                val date = optional("paidAt") ?: optional("createdAt")
                BillOrder(getString("orderNo"), decimal("amount"), optional("planName"),
                    date?.take(16)?.replace('T', ' '), optional("invoiceStatus"), optional("invoiceNo"))
            }
        }
    }

    override suspend fun detail(id: String): BillDetail {
        val row = request("order", id = id) as? JSONObject ?: throw JSONException("Invalid invoice")
        return with(row) {
            BillDetail(getString("invoiceNo"), getString("status"), decimal("amount"), getString("headerType"),
                getString("invoiceType"), getString("headerName"), optional("taxNumber"), getString("email"), optional("failedReason"))
        }
    }

    override suspend fun submit(orders: List<BillOrder>, draft: InvoiceDraft) {
        val data = request("create", payload = draft.payload(orders)) as? JSONObject
        if ((data?.opt("invoiceNo") as? String).isNullOrBlank()) throw JSONException("Missing receipt")
    }

    private fun checkAccount() {
        environment.requireCurrent()
        if (!isCurrent()) throw CancellationException("Account changed")
    }

    private suspend fun request(route: String, id: String? = null, payload: JSONObject? = null): Any =
        withContext(Dispatchers.IO) {
            val url = environment.apiBaseUrl.toString().toHttpUrl().newBuilder().addPathSegments("api/invoice")
                .addPathSegment(route).apply { if (id != null) addPathSegment(id) }.build()
            checkAccount()
            var access = token(false, null)
            suspend fun execute(): Any {
                ensureActive()
                checkAccount()
                val request = Request.Builder().url(businessUrl(url)).header("Authorization", "Bearer $access")
                    .header("Accept", "application/json").header("Accept-Language", L10n.languageTag)
                if (payload != null) {
                    // A lost response must be reconciled against order status before a second POST.
                    request.post(object : RequestBody() {
                        override fun contentType() = "application/json; charset=utf-8".toMediaType()
                        override fun isOneShot() = true
                        override fun writeTo(sink: BufferedSink) { sink.writeUtf8(payload.toString()) }
                    })
                }
                return send(request.build()).also { checkAccount() }
            }
            try { execute() } catch (error: ProfileHttpException) {
                if (!usageNeedsLogin(error)) throw error
                ensureActive()
                checkAccount()
                access = token(true, access)
                execute()
            }
        }

    private suspend fun send(request: Request): Any = suspendCancellableCoroutine { continuation ->
        val call = client.newCall(request)
        continuation.invokeOnCancellation { call.cancel() }
        call.enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) { continuation.resumeWith(Result.failure(e)) }
            override fun onResponse(call: Call, response: Response) {
                val result = runCatching {
                    response.use {
                        checkAccount()
                        val source = it.body?.source() ?: throw IOException("Missing response")
                        if (source.request(2_097_153)) throw IOException("Response too large")
                        val raw = source.readUtf8()
                        val json = try { JSONObject(raw) } catch (e: JSONException) {
                            if (it.isSuccessful) throw e else null
                        }
                        // A malformed success envelope cannot establish whether a POST was accepted.
                        val code = json?.opt("code")?.toString()?.toIntOrNull()
                        if (it.isSuccessful && code == null) throw JSONException("Invalid result code")
                        if (!it.isSuccessful || code != 0) {
                            throw ProfileHttpException(it.code, json?.optional("message").orEmpty(), code)
                        }
                        json!!.get("data")
                    }
                }
                continuation.resumeWith(result)
            }
        })
    }
}
