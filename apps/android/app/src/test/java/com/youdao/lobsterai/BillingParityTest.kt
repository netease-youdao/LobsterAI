package com.youdao.lobsterai

import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.json.JSONException
import org.junit.Assert.*
import org.junit.Test
import java.net.SocketTimeoutException

class BillingParityTest {
    private val one = BillOrder("first", "198.00".toBigDecimal(), null, null, null, null)
    private val two = one.copy(id = "second", amount = "529.00".toBigDecimal())
    private val draft = InvoiceDraft(name = " Test ", email = " test@example.com ")

    @Test fun batchAndPerOrderPricesUseTheSameRulesAsIOS() {
        assertEquals("¥727.00", billMoney(invoiceAmount(listOf(one, two))))
        assertEquals("-¥198.00", billMoney(invoiceAmount(listOf(one.copy(amount = one.amount.negate())))))
        assertEquals("¥727.00", billMoney(invoiceAmount(listOf(one.copy(amount = one.amount.negate()), two))))
        assertEquals("¥1,000.00", billMoney("1000".toBigDecimal()))
        assertEquals("unissued", billStatus(null))
        assertEquals("unknown", billStatus("new-server-state"))
    }

    @Test fun payloadRejectsDuplicateIneligibleAndOversizeSelections() {
        val valid = (1..50).map { one.copy(id = it.toString()) }
        assertEquals(50, draft.payload(valid).getJSONArray("orderNos").length())
        listOf(emptyList(), listOf(one, one), valid + two, listOf(one.copy(invoiceNo = "pending")),
            listOf(one.copy(status = "failed"))).forEach { batch ->
            assertThrows(IllegalArgumentException::class.java) { draft.payload(batch) }
        }
    }

    @Test fun validationTrimsInputAndRestrictsSpecialInvoicesToCompanies() {
        assertEquals(setOf("header", "email"), InvoiceDraft().errors().keys)
        assertEquals("nameTooLong", draft.copy(name = "😀".repeat(101)).errors()["header"])
        assertEquals("invalid.email", draft.copy(email = "bad@domain").errors()["email"])
        val company = draft.copy(enterprise = true, special = true)
        assertEquals("taxRequired", company.errors()["tax"])
        assertEquals("invalid.tax", company.copy(tax = "A".repeat(21)).errors()["tax"])
        val payload = company.copy(tax = " abcdef123456789 ").payload(listOf(one))
        assertEquals("ABCDEF123456789", payload.getString("taxNumber"))
        assertEquals("special", payload.getString("invoiceType"))
        assertEquals("Test", payload.getString("headerName"))
        assertEquals("test@example.com", payload.getString("email"))
        val personal = company.copy(enterprise = false).payload(listOf(two))
        assertFalse(personal.has("taxNumber"))
        assertEquals("ordinary", personal.getString("invoiceType"))
    }

    @Test fun transportRefreshesRejectedTokenAndReadsActualEnvelopeShapes() = runBlocking {
        val headers = mutableListOf<String?>()
        val client = OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            headers += request.header("Authorization")
            val raw = when {
                headers.size == 1 -> """{"code":-1,"message":"未登录"}"""
                request.url.encodedPath.endsWith("/billing") ->
                    """{"code":0,"data":[{"orderNo":"first","amount":198.00,"invoiceNo":null,"paidAt":"2026-11-09T18:04:12"}]}"""
                else -> {
                    assertTrue(request.url.encodedPath.endsWith("order/test%2Forder"))
                    """{"code":0,"data":{"invoiceNo":"I","amount":"198.00","status":"pending","headerType":"personal","invoiceType":"ordinary","headerName":"Test","email":"test@example.com"}}"""
                }
            }
            Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(200).message("OK").body(raw.toResponseBody()).build()
        }.build()
        val api = BillingService(AppConfiguration.capture(), { true }, { force, _ -> if (force) "new" else "old" }, client)
        val order = api.orders().single()
        assertTrue(order.eligible)
        assertEquals("2026-11-09 18:04", order.date)
        assertEquals("¥198.00", billMoney(order.amount))
        assertEquals("pending", api.detail("test/order").status)
        assertEquals(listOf("Bearer old", "Bearer new", "Bearer old"), headers)
    }

    @Test fun malformedCreateAcknowledgementLeavesSubmissionUnconfirmed() {
        for (raw in listOf(
            """{"code":null,"data":{"invoiceNo":"I"}}""",
            """{"code":0.5,"data":{"invoiceNo":"I"}}""",
            """{"code":"invalid","data":{"invoiceNo":"I"}}""",
            """{"code":0,"data":{"invoiceNo":12345}}"""
        )) {
            var posts = 0
            val client = OkHttpClient.Builder().addInterceptor { chain ->
                posts++
                Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1).code(200).message("OK")
                    .body(raw.toResponseBody()).build()
            }.build()
            val api = BillingService(AppConfiguration.capture(), { true }, { _, _ -> "token" }, client)
            val error = runCatching { runBlocking { api.submit(listOf(one), draft) } }.exceptionOrNull()
            assertTrue("Expected unconfirmed result for $raw, got $error", error is JSONException)
            assertEquals(1, posts)
        }
    }

    @Test fun changedAccountDiscardsResponseAndNeverRefreshesItsToken() {
        for (code in listOf(0, 401)) {
            var sameAccount = true
            var tokens = 0
            val client = OkHttpClient.Builder().addInterceptor { chain ->
                sameAccount = false
                Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1).code(200).message("OK")
                    .body("""{"code":$code,"data":[]}""".toResponseBody()).build()
            }.build()
            val api = BillingService(AppConfiguration.capture(), { sameAccount }, { _, _ -> tokens++; "old" }, client)
            assertThrows(kotlinx.coroutines.CancellationException::class.java) { runBlocking { api.orders() } }
            assertEquals(1, tokens)
        }
    }

    @Test fun uncertainCreateNeverReplaysThePost() {
        for (lost in listOf(false, true)) {
            var posts = 0
            val client = OkHttpClient.Builder().addInterceptor { chain ->
                posts++
                assertEquals("POST", chain.request().method)
                assertTrue(chain.request().body!!.isOneShot())
                if (lost) throw SocketTimeoutException()
                Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1).code(200).message("OK")
                    .body("""{"code":0,"data":{}}""".toResponseBody()).build()
            }.build()
            val api = BillingService(AppConfiguration.capture(), { true }, { _, _ -> "token" }, client)
            val error = runCatching { runBlocking { api.submit(listOf(one), draft) } }.exceptionOrNull()
            assertTrue(error is JSONException || error is SocketTimeoutException)
            assertEquals(1, posts)
        }
    }
}
