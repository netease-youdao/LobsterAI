package com.youdao.lobsterai

import android.content.Context
import android.graphics.BitmapFactory
import android.os.SystemClock
import androidx.compose.runtime.*
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.*
import org.json.JSONObject
import java.net.URI
import java.security.MessageDigest
import kotlin.random.Random

internal object MobileRoute {
    const val TRIAL = "lobsterai://view/trial"
    const val PURCHASE = "lobsterai://view/subscription"
    const val PROFILE = "lobsterai://view/settings"
    const val USAGE = "lobsterai://settings/usage"

    fun web(link: String, httpsOnly: Boolean = false): Boolean = runCatching {
        val url = URI(link)
        val scheme = url.scheme?.lowercase()
        (scheme == "https" || (!httpsOnly && scheme == "http")) &&
            !url.host.isNullOrBlank() && url.userInfo == null && url.port <= 65535
    }.getOrDefault(false)
}

internal data class TrialOffer(
    val campaign: String, val planId: String, val menu: Boolean, val monthly: String,
    val available: Boolean = true,
    val discount: EmployeeSubscriptionDiscount? = null,
) {
    fun visibleInAccount(subscription: ProfileSubscription?): Boolean =
        menu && available && subscription?.status != "active"

    companion object {
        fun read(data: JSONObject): TrialOffer? {
            if (!data.optBoolean("active") || !data.optBoolean("eligible") || data.optInt("trialDays") != 7 ||
                data.optInt("credits") != 1000 || data.optString("price").toBigDecimalOrNull()?.compareTo("0.01".toBigDecimal()) != 0) return null
            val campaign = (data.opt("campaignCode") as? String)?.takeIf { it.isNotBlank() } ?: return null
            val planId = data.optString("planId").toLongOrNull()?.takeIf { it > 0 } ?: return null
            fun money(key: String) = data.optString(key).toBigDecimalOrNull()?.stripTrailingZeros()
                ?.takeIf { it.signum() > 0 && it.scale() <= 2 }
            val monthly = money("renewalPrice") ?: return null
            // A server still returning the web offer must not advertise its first-month price in the app.
            if (data.optBoolean("firstRenewalDiscountEnabled") || money("firstRenewalPrice") != monthly) return null
            return TrialOffer(campaign, planId.toString(), data.optBoolean("clientMenuEntryVisible"),
                monthly.toPlainString(),
                discount = EmployeeSubscriptionDiscount.read(data, monthly.movePointRight(2).longValueExact()))
        }
    }
}

internal data class MobileAd(
    val id: Long, val revision: Long, val placement: String, val weight: Int, val frequency: String,
    val link: String, val secondaryLink: String,
    val headline: String, val highlight: String, val theme: String, val title: String, val body: String,
    val primary: String, val secondary: String, val image: String, val until: Long,
) {
    val key = "$id.$revision"
    val modal get() = placement == MODAL

    fun report(entry: String? = null) {
        AppAnalytics.record(RLogAction.AD, "operation" to if (entry == null) "impression" else "click",
            "placement" to placement, "ad_id" to id, "ad_revision" to revision,
            "creative_type" to if (image.isEmpty()) "card" else "image",
            "entry" to (entry ?: "creative"))
    }

    companion object {
        private const val MODAL = "mobile_launch_modal"

        fun read(row: JSONObject, serverTime: Long, received: Long): MobileAd? {
            val card = row.getJSONObject("card")
            if (card.optString("platform") !in setOf("both", "android")) return null
            fun field(key: String) = if (card.isNull(key)) "" else card.optString(key)
            val placement = row.getString("placement")
            if (placement != "mobile_home_banner" && placement != MODAL) return null
            val link = row.getString("linkUrl")
            val image = row.optString("imageUrl")
            if (image.isNotEmpty() && !MobileRoute.web(image, httpsOnly = true)) return null
            if (image.isEmpty() && field("headline").isBlank()) return null
            return MobileAd(row.getLong("id"), row.getLong("revision"), placement,
                row.optInt("weight", 1).coerceIn(1, 100), row.optString("displayFrequency"), link, field("secondaryLink"),
                field("headline"), field("highlight"), field("theme"), field("title"), field("body"), field("primary"),
                field("secondary"), image, received + row.getLong("offlineAtEpochMs") - serverTime)
        }
    }
}

// Process lifetime is the launch boundary, including Activity recreation and account switches.
private val closedThisLaunch = mutableSetOf<String>()
private val modalShownFor = mutableSetOf<String>()

@Stable
internal class MobilePromotions(context: Context, private val user: LoginUser?, private val api: HttpProfileService) {
    private val environment = AppConfiguration.capture()
    private val session = LoginGateway.sessionGeneration()
    private val app = context.applicationContext
    private val prefs = app.getSharedPreferences("mobile_promotions", Context.MODE_PRIVATE)
    private val scope = environment.environment.name + "." +
        MessageDigest.getInstance("SHA-256").digest((user?.ownerId ?: "guest").toByteArray()).joinToString("") { "%02x".format(it) }
    private var day = 0L
    private var trialUntil = 0L
    var trial by mutableStateOf<TrialOffer?>(null)
        private set
    var openedTrial by mutableStateOf<TrialOffer?>(null)
        private set
    var top by mutableStateOf<MobileAd?>(null)
        private set
    var sheet by mutableStateOf<MobileAd?>(null)
        private set
    var refresh by mutableIntStateOf(0)
        private set
    private var closedBanner: String? = null

    fun invalidateTrial() {
        trial = null
        trialUntil = 0L
        refresh++
    }

    fun openTrial(): Boolean {
        val offer = trial ?: return false
        if (session != LoginGateway.sessionGeneration() || environment !== AppConfiguration.capture()) return false
        if (SystemClock.elapsedRealtime() >= trialUntil) {
            invalidateTrial()
            return false
        }
        openedTrial = offer
        return true
    }

    private fun allowed(link: String) = when (link) {
        MobileRoute.TRIAL -> trial != null
        MobileRoute.PURCHASE -> BuildConfig.SUBSCRIPTIONS_ENABLED && BuildConfig.WECHAT_TEST_APP_ID.isNotBlank() && user != null
        MobileRoute.PROFILE, MobileRoute.USAGE -> user != null
        else -> MobileRoute.web(link)
    }

    private fun available(ad: MobileAd): Boolean {
        val key = "$scope.${ad.key}"
        if (key in closedThisLaunch) return false
        return when (ad.frequency) {
            "once" -> !prefs.contains(key)
            "daily" -> prefs.getLong(key, -1) != day
            else -> true
        }
    }

    private fun choose(items: List<MobileAd>, current: MobileAd?): MobileAd? {
        items.firstOrNull { it.key == current?.key }?.let { return it }
        val options = items.filter(::available)
        if (options.isEmpty()) return null
        var n = Random.nextInt(options.sumOf { it.weight })
        return options.first { n -= it.weight; n < 0 }
    }

    fun mark(ad: MobileAd, dismissed: Boolean = false) {
        val key = "$scope.${ad.key}"
        if (ad.modal) modalShownFor.add(scope)
        if (ad.frequency == "once" && !dismissed) return
        closedThisLaunch.add(key)
        if (ad.frequency != "every_launch") prefs.edit().putLong(key, day).apply()
    }

    fun close(ad: MobileAd) {
        mark(ad, dismissed = true)
        if (ad.modal) sheet = null else { top = null; closedBanner = ad.key }
    }

    private suspend fun fetch(trial: Boolean): JSONObject? = withContext(Dispatchers.IO) {
        try {
            environment.requireCurrent()
            if (session != LoginGateway.sessionGeneration()) return@withContext null
            if (user == null) return@withContext api.mobileBanners(null)
            val auth = LoginGateway.currentSession(app)
            val token = LoginGateway.businessAccessToken(app, user, auth)
            fun get(access: String) = if (trial) api.trialStatus(access) else api.mobileBanners(access)
            try { get(token) } catch (e: ProfileHttpException) {
                if (!isBusinessAuthenticationRejected(e)) throw e
                get(LoginGateway.businessAccessToken(app, user, auth, true, token))
            }
        } catch (cancelled: CancellationException) { throw cancelled }
        catch (_: Exception) { null }
    }

    suspend fun load(): Long = coroutineScope {
        val revision = refresh
        val received = SystemClock.elapsedRealtime()
        if (trialUntil <= received) trial = null
        fun current(ad: MobileAd) = ad.until > SystemClock.elapsedRealtime() &&
            allowed(ad.link) && (ad.secondaryLink.isBlank() || allowed(ad.secondaryLink))
        if (top?.let(::current) == false) top = null
        if (sheet?.let(::current) == false) sheet = null
        val ads = async { fetch(false) }
        val state = if (user != null && BuildConfig.SUBSCRIPTIONS_ENABLED && BuildConfig.WECHAT_TEST_APP_ID.isNotBlank())
            fetch(true) else null
        val result = ads.await()
        if (revision != refresh || session != LoginGateway.sessionGeneration() || environment !== AppConfiguration.capture()) return@coroutineScope 60_000L
        val campaignTime = state?.optLong("serverTimeEpochMs") ?: 0L
        val starts = (state?.optLong("startAtEpochMs") ?: 0L) - campaignTime
        val ends = (state?.optLong("endAtEpochMs") ?: 0L) - campaignTime
        trialUntil = received + ends
        trial = state?.takeIf { campaignTime > 0 && starts <= 0 && trialUntil > SystemClock.elapsedRealtime() }
            ?.let { runCatching { TrialOffer.read(it) }.getOrNull() }
        val now = result?.optLong("serverTimeEpochMs") ?: 0L
        day = (now + 28_800_000L) / 86_400_000L
        val rows = result?.optJSONArray("banners")
        val items = (0 until (rows?.length() ?: 0)).mapNotNull { index ->
            runCatching { MobileAd.read(rows!!.getJSONObject(index), now, received) }.getOrNull()
        }.filter(::current)
        val headers = items.filterNot { it.modal }
        top = if (headers.any { it.key == closedBanner }) null else choose(headers, top)
        val modals = items.filter { it.modal }
        sheet = if (scope in modalShownFor) modals.firstOrNull { it.key == sheet?.key } else choose(modals, sheet)
        val interval = result?.optLong("nextRefreshAtEpochMs")?.minus(now) ?: 60_000L
        val boundary = listOf(starts, ends).firstOrNull { it > 0 } ?: 300_000L
        (minOf(interval, boundary) - (SystemClock.elapsedRealtime() - received)).coerceIn(1000L, 300_000L)
    }
}

@Composable
internal fun rememberMobilePromotions(user: LoginUser?, testMode: Boolean, api: HttpProfileService): MobilePromotions {
    val context = LocalContext.current
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val state = remember(user?.ownerId, testMode, api, LoginGateway.sessionGeneration()) { MobilePromotions(context, user, api) }
    LaunchedEffect(state, lifecycle, state.refresh) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            while (isActive) delay(state.load())
        }
    }
    return state
}

private val promoImages by lazy { mutableMapOf<String, ExpertAvatarHttpClient>() }

@Composable
internal fun rememberAdImage(source: String): ImageBitmap? {
    val directory = LocalContext.current.cacheDir.resolve("mobile-ad-images")
    return produceState<ImageBitmap?>(null, source) {
        if (source.isEmpty()) return@produceState
        value = withContext(Dispatchers.IO) {
            runCatching {
                val client = synchronized(promoImages) {
                    promoImages.getOrPut(directory.path) { ExpertAvatarHttpClient(directory) }
                }
                val data = client.get(source, 5 * 1024 * 1024, image = true)
                val options = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                BitmapFactory.decodeByteArray(data, 0, data.size, options)
                require(options.outWidth in 1..8192 && options.outHeight in 1..8192)
                options.inJustDecodeBounds = false
                while (maxOf(options.outWidth, options.outHeight) / options.inSampleSize.coerceAtLeast(1) > 1600)
                    options.inSampleSize = options.inSampleSize.coerceAtLeast(1) * 2
                BitmapFactory.decodeByteArray(data, 0, data.size, options)?.asImageBitmap()
            }.getOrNull()
        }
    }.value
}
