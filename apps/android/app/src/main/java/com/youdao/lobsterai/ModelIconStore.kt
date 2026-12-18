package com.youdao.lobsterai

import android.content.Context
import android.content.SharedPreferences
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import okhttp3.*
import java.io.IOException
import java.util.concurrent.TimeUnit

/** Independent public catalog: no account credentials, and no model selection mutations. */
internal object ModelIconStore {
    private val client = OkHttpClient.Builder().callTimeout(15, TimeUnit.SECONDS).build()
    private val main = Handler(Looper.getMainLooper())
    private var preferences: SharedPreferences? = null
    var scope by mutableStateOf(AppConfiguration.capture())
        private set
    private var catalog by mutableStateOf<ModelIconCatalog?>(null)
    private var request: Call? = null
    private var lastAttempt: Long? = null
    private fun cacheKey() = "v1.${scope.environment.name}"
    fun environmentChanged() {
        request?.cancel(); request = null; lastAttempt = null
        scope = AppConfiguration.capture()
        catalog = preferences?.getString(cacheKey(), null)?.let { runCatching { ModelIconCatalog.parse(it) }.getOrNull() }
        if (preferences != null) load()
    }
    fun load(context: Context? = null) {
        if (preferences == null && context != null) {
            preferences = context.applicationContext.getSharedPreferences("model_icons", Context.MODE_PRIVATE)
            catalog = preferences?.getString(cacheKey(), null)?.let { runCatching { ModelIconCatalog.parse(it) }.getOrNull() }
        }
        if (scope !== AppConfiguration.capture()) { environmentChanged(); return }
        if (request != null || lastAttempt?.let { SystemClock.elapsedRealtime() - it < 60_000 } == true) return
        lastAttempt = SystemClock.elapsedRealtime()
        val expectedScope = scope
        val key = cacheKey()
        val call = client.newCall(Request.Builder().url(scope.environment.modelIconCatalogUrl).build())
        request = call
        fun complete(text: String?, result: ModelIconCatalog?) {
            main.post {
                if (request !== call || scope !== expectedScope || AppConfiguration.capture() !== expectedScope) return@post
                request = null
                if (text != null && result != null) {
                    catalog = result
                    preferences?.edit()?.putString(key, text)?.apply()
                }
            }
        }
        call.enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) = complete(null, null)
            override fun onResponse(call: Call, response: Response) {
                val text = runCatching { response.use {
                    if (!it.isSuccessful) return@use null
                    val body = it.body ?: return@use null
                    body.byteStream().use streamUse@ { stream ->
                        val out = java.io.ByteArrayOutputStream()
                        val buffer = ByteArray(8192)
                        while (true) {
                            val count = stream.read(buffer)
                            if (count < 0) break
                            if (out.size() + count > 1_048_576) return@streamUse null
                            out.write(buffer, 0, count)
                        }
                        out.toString("UTF-8")
                    }
                } }.getOrNull()
                complete(text, text?.let { runCatching { ModelIconCatalog.parse(it) }.getOrNull() })
            }
        })
    }
    fun iconKey(identity: ModelIconIdentity): String? = catalog?.iconKey(identity) ?: ModelIconCatalog.desktopFallback(identity)
}

@Composable
internal fun ModelBrandIcon(identity: ModelIconIdentity, size: Dp = 18.dp, modifier: Modifier = Modifier) {
    val context = LocalContext.current
    val scope = ModelIconStore.scope
    LaunchedEffect(scope) { ModelIconStore.load(context) }
    val dark = isLobsterInDarkTheme()
    val resource = when (ModelIconStore.iconKey(identity)) {
        "Anthropic" -> if (dark) R.drawable.model_icon_anthropic_dark else R.drawable.model_icon_anthropic_light
        "BalancedModel" -> if (dark) R.drawable.model_icon_balancedmodel_dark else R.drawable.model_icon_balancedmodel_light
        "Custom" -> if (dark) R.drawable.model_icon_custom_dark else R.drawable.model_icon_custom_light
        "DeepSeek" -> if (dark) R.drawable.model_icon_deepseek_dark else R.drawable.model_icon_deepseek_light
        "Doubao" -> if (dark) R.drawable.model_icon_doubao_dark else R.drawable.model_icon_doubao_light
        "Gemini" -> if (dark) R.drawable.model_icon_gemini_dark else R.drawable.model_icon_gemini_light
        "GitHubCopilot" -> if (dark) R.drawable.model_icon_githubcopilot_dark else R.drawable.model_icon_githubcopilot_light
        "HappyHorse" -> if (dark) R.drawable.model_icon_happyhorse_dark else R.drawable.model_icon_happyhorse_light
        "LmStudio" -> if (dark) R.drawable.model_icon_lmstudio_dark else R.drawable.model_icon_lmstudio_light
        "MiniMax" -> if (dark) R.drawable.model_icon_minimax_dark else R.drawable.model_icon_minimax_light
        "Moonshot" -> if (dark) R.drawable.model_icon_moonshot_dark else R.drawable.model_icon_moonshot_light
        "Ollama" -> if (dark) R.drawable.model_icon_ollama_dark else R.drawable.model_icon_ollama_light
        "OpenAI" -> if (dark) R.drawable.model_icon_openai_dark else R.drawable.model_icon_openai_light
        "OpenRouter" -> if (dark) R.drawable.model_icon_openrouter_dark else R.drawable.model_icon_openrouter_light
        "Qianfan" -> if (dark) R.drawable.model_icon_qianfan_dark else R.drawable.model_icon_qianfan_light
        "Qwen" -> if (dark) R.drawable.model_icon_qwen_dark else R.drawable.model_icon_qwen_light
        "Stepfun" -> if (dark) R.drawable.model_icon_stepfun_dark else R.drawable.model_icon_stepfun_light
        "UltimateModel" -> if (dark) R.drawable.model_icon_ultimatemodel_dark else R.drawable.model_icon_ultimatemodel_light
        "Volcengine" -> if (dark) R.drawable.model_icon_volcengine_dark else R.drawable.model_icon_volcengine_light
        "Xai" -> if (dark) R.drawable.model_icon_xai_dark else R.drawable.model_icon_xai_light
        "Xiaomi" -> if (dark) R.drawable.model_icon_xiaomi_dark else R.drawable.model_icon_xiaomi_light
        "YouDaoZhiYun" -> if (dark) R.drawable.model_icon_youdaozhiyun_dark else R.drawable.model_icon_youdaozhiyun_light
        "Zhipu" -> if (dark) R.drawable.model_icon_zhipu_dark else R.drawable.model_icon_zhipu_light
        else -> if (dark) R.drawable.model_icon_custom_dark else R.drawable.model_icon_custom_light
    }
    Image(painterResource(resource), contentDescription = null, modifier = modifier.size(size))
}
