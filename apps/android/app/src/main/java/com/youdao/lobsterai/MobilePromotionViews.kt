package com.youdao.lobsterai

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

internal fun promotionText(zh: String, en: String) = if (L10n.languageTag.startsWith("en")) en else zh

private class TrialColors(dark: Boolean) {
    val accent = if (dark) Color(0xFFB69BFF) else Color(0xFF7039F5)
    val ink = if (dark) Color.White else Color(0xFF19182D)
    val muted = if (dark) Color(0xFFB5B4CC) else Color(0xFF565573)
}

private val trialPurple = Brush.horizontalGradient(listOf(Color(0xFF6A50F4), Color(0xFF8651FB), Color(0xFFC27EFF)))

@Composable
internal fun TrialEntry(language: AppLanguage, compact: Boolean, onClick: () -> Unit) {
    val colors = TrialColors(isLobsterInDarkTheme())
    val price = "¥0.01"
    val title = storageText("$price 解锁 1000 积分", "1,000 credits for $price", language)
    val terms = storageText("体验 7 天标准版，之后按月自动续订", "7 days of Standard, then renews monthly", language)
    if (compact) {
        Box(Modifier.clip(RoundedCornerShape(22.dp)).clickable(role = Role.Button, onClick = onClick)
            .heightIn(min = 48.dp), contentAlignment = Alignment.Center) {
            val shape = RoundedCornerShape(22.dp)
            Row(Modifier.clip(shape).trialBackground(entry = true)
                .border(.5.dp, colors.accent.copy(alpha = .22f), shape)
                .padding(start = 14.dp, end = 10.dp, top = 9.dp, bottom = 9.dp),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(title, Modifier.weight(1f, fill = false).clearAndSetSemantics { contentDescription = "$title. $terms" },
                    color = colors.accent, style = LobsterTypography.Emphasis, fontWeight = FontWeight.SemiBold)
                LobsterIcon(LobsterIconName.ChevronRight, 14.dp, tint = colors.accent)
            }
        }
    } else {
        Row(Modifier.fillMaxWidth().trialBackground(entry = true).clickable(role = Role.Button, onClick = onClick)
            .padding(horizontal = 16.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            if (LocalDensity.current.fontScale <= 1.25f) {
                Image(painterResource(R.drawable.trial_crown), null, Modifier.size(36.dp, 30.dp))
            }
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                Text(buildAnnotatedString {
                    append(title)
                    val start = title.indexOf(price)
                    if (start >= 0) addStyle(SpanStyle(color = colors.accent), start, start + price.length)
                }, style = LobsterTypography.CardTitle, color = colors.ink, fontWeight = FontWeight.Bold)
                Text(terms, style = LobsterTypography.Caption, color = colors.muted)
            }
            Box(Modifier.size(28.dp).background(trialPurple, CircleShape), contentAlignment = Alignment.Center) {
                LobsterIcon(LobsterIconName.ArrowRight, 16.dp, tint = Color.White)
            }
        }
    }
}

private fun gradient(theme: String) = Brush.linearGradient(when (theme) {
    "ocean" -> listOf(Color(0xFF1663CC), Color(0xFF138EA8))
    "ink" -> listOf(Color(0xFF161922), Color(0xFF41435A))
    else -> listOf(Color(0xFF7045EF), Color(0xFF9159F6))
})

@Composable
private fun Artwork(ad: MobileAd, image: ImageBitmap?) {
    val ratio = if (ad.modal) 408f / 267 else 392f / 71
    if (image != null) {
        Image(image, ad.headline.ifBlank { ad.title.ifBlank { promotionText("查看活动", "View offer") } },
            Modifier.fillMaxWidth().aspectRatio(ratio), contentScale = ContentScale.Crop)
        return
    }
    BoxWithConstraints(Modifier.fillMaxWidth().background(gradient(ad.theme)), contentAlignment = Alignment.Center) {
        Spacer(Modifier.fillMaxWidth().aspectRatio(ratio))
        val compact = maxWidth < 350.dp || ad.headline.length + ad.highlight.length > 20
        val size = if (ad.modal) 26 else if (compact) 16 else 21
        Text(buildAnnotatedString {
            append(ad.headline)
            if (ad.highlight.isNotBlank()) withStyle(SpanStyle(color = Color(0xFFEBFF68))) {
                append(if (ad.modal) "\n" else " ")
                append(ad.highlight)
            }
        }, Modifier.padding(start = 20.dp, end = if (ad.modal) 20.dp else 34.dp, top = 14.dp, bottom = 14.dp),
            textAlign = TextAlign.Center, fontSize = size.sp, lineHeight = (size + 7).sp,
            color = Color.White, fontWeight = FontWeight.Bold)
    }
}

internal val LocalHomeBannerAllowed = compositionLocalOf { false }

@Composable
internal fun MobileTopBanner(promotions: MobilePromotions, active: Boolean, open: (String) -> Unit) {
    if (!LocalHomeBannerAllowed.current) return
    val ad = promotions.top ?: return
    val image = key(ad.key) { rememberAdImage(ad.image) }
    if (image == null && ad.image.isNotEmpty()) return
    key(ad.key) {
        var inWindow by remember { mutableStateOf(false) }
        if (active && inWindow) LaunchedEffect(Unit) { ad.report() }
        Box(Modifier.padding(horizontal = 16.dp, vertical = 6.dp).clip(RoundedCornerShape(15.dp))
            .onGloballyPositioned { inWindow = !it.boundsInWindow().isEmpty }) {
            Box(Modifier.clickable(role = Role.Button) {
                ad.report("creative")
                open(ad.link)
            }) { Artwork(ad, image) }
            IconButton(onClick = { promotions.close(ad) }, modifier = Modifier.align(Alignment.TopEnd).size(44.dp)) {
                Box(Modifier.size(20.dp).background(Color.Black.copy(alpha = .28f), CircleShape), contentAlignment = Alignment.Center) {
                    LobsterIcon(LobsterIconName.Close, 13.dp, tint = Color.White,
                        contentDescription = promotionText("关闭广告", "Dismiss banner"))
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun MobilePromotionSheet(promotions: MobilePromotions, open: (String) -> Unit) {
    val ad = promotions.sheet ?: return
    val image = key(ad.key) { rememberAdImage(ad.image) }
    if (image == null && ad.image.isNotEmpty()) return
    key(ad.key) {
        val ink = drawerPalette().primary
        val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
        fun finish(link: String = "", entry: String? = null) {
            if (entry != null && link.isNotBlank()) ad.report(entry)
            promotions.close(ad)
            if (link.isNotEmpty()) open(link)
        }
        LobsterBottomSheet(onDismissRequest = { finish() }, modifier = Modifier.padding(8.dp),
            sheetState = sheetState,
            shape = RoundedCornerShape(26.dp), dragHandle = null) {
            LaunchedEffect(ad.key) { promotions.mark(ad) }
            if (sheetState.isVisible) LaunchedEffect(Unit) { ad.report() }
            Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()),
                horizontalAlignment = Alignment.CenterHorizontally) {
                Artwork(ad, image)
                Column(Modifier.padding(horizontal = 24.dp, vertical = 28.dp),
                    horizontalAlignment = Alignment.CenterHorizontally) {
                    if (ad.title.isNotBlank()) Text(ad.title, style = LobsterTypography.CardTitle,
                        fontSize = 18.sp, color = ink, textAlign = TextAlign.Center)
                    if (ad.body.isNotBlank()) Text(ad.body, Modifier.padding(top = 14.dp),
                        style = LobsterTypography.SecondaryBody, lineHeight = 24.sp,
                        color = drawerPalette().secondary, textAlign = TextAlign.Center)
                    Spacer(Modifier.height(28.dp))
                    Button(onClick = { finish(ad.link, "primary") }, modifier = Modifier.fillMaxWidth().heightIn(min = 50.dp),
                        shape = RoundedCornerShape(15.dp), colors = primaryActionButtonColors()) {
                        Text(ad.primary.ifBlank { promotionText("查看详情", "View details") }, style = LobsterTypography.CardTitle)
                    }
                    if (ad.secondary.isNotBlank()) {
                        Spacer(Modifier.height(12.dp))
                        Button(onClick = { finish(ad.secondaryLink, "secondary") }, modifier = Modifier.fillMaxWidth().heightIn(min = 50.dp),
                            shape = RoundedCornerShape(15.dp),
                            colors = ButtonDefaults.buttonColors(containerColor = ink.copy(alpha = .12f), contentColor = ink)) {
                            Text(ad.secondary, style = LobsterTypography.CardTitle)
                        }
                    }
                }
            }
        }
    }
}

@Composable
internal fun TrialActivityPage(modifier: Modifier, offer: TrialOffer?, account: LoginUser?, testMode: Boolean,
                               onBenefitsChanged: (String) -> Unit) {
    val checkout = rememberSubscriptionCheckout(account, testMode, onBenefitsChanged = onBenefitsChanged)
    val ink = drawerPalette().primary
    if (checkout == null) {
        Text(promotionText("体验活动暂不可用", "Trial unavailable"), modifier.padding(20.dp), color = ink)
        return
    }
    Box(modifier, contentAlignment = Alignment.TopCenter) {
        // Fill the viewport before scrolling so the actions sit at the bottom on taller screens.
        Column(Modifier.widthIn(max = 720.dp).fillMaxSize().verticalScroll(rememberScrollState())
            .padding(horizontal = 18.dp).padding(top = 16.dp, bottom = 8.dp),
            verticalArrangement = Arrangement.SpaceBetween, horizontalAlignment = Alignment.CenterHorizontally) {
            // Keep recovery mounted even if WeChat returns to a recreated Activity after eligibility ended.
            checkout(offer?.let {
                PurchasePlan(it.planId, promotionText("标准版体验", "Standard trial"), "¥0.01", "1000",
                    null, null, 0, emptyList(), trial = it)
            })
        }
    }
}

@Composable
internal fun Modifier.trialBackground(entry: Boolean = false): Modifier {
    val dark = isLobsterInDarkTheme()
    val base = if (dark) Color(0xFF101019) else Color(0xFFFBFAFF)
    val blue = if (dark) Color(0xFF29255A) else Color(0xFFDEE4FF)
    val pink = if (dark) Color(0xFF402141) else Color(0xFFFFE3F4)
    return background(base).drawWithCache {
        val radius = (if (entry) size.width * .8f else size.height * .65f).coerceAtLeast(1f)
        val left = Brush.radialGradient(listOf(blue, blue.copy(alpha = 0f)), Offset.Zero, radius)
        val right = Brush.radialGradient(listOf(pink, pink.copy(alpha = 0f)), Offset(size.width, 0f), radius)
        onDrawBehind {
            drawRect(left)
            drawRect(right)
        }
    }
}

@Composable
internal fun TrialOfferCard() {
    val dark = isLobsterInDarkTheme()
    val colors = TrialColors(dark)
    val divider = if (dark) Color(0xFF39374B) else Color(0xFFEAE7F8)
    BoxWithConstraints(Modifier.fillMaxWidth().padding(horizontal = 2.dp)) {
        val scale = LocalDensity.current.fontScale
        val compact = LocalConfiguration.current.screenHeightDp < 820 || maxWidth < 330.dp
        val narrow = maxWidth < 300.dp * scale || scale > 1.2f
        val largeText = scale > 1.45f
        Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
            Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
                if (!narrow) {
                    TrialStar(Modifier.align(Alignment.TopStart).offset(16.dp, (-6).dp).size(14.dp), Color(0xFFAD86FF))
                    TrialStar(Modifier.align(Alignment.TopStart).offset(6.dp, 8.dp).size(8.dp), Color(0xFFAD86FF))
                    TrialStar(Modifier.align(Alignment.TopEnd).offset((-6).dp, 1.dp).size(13.dp), Color(0xFFF184ED))
                }
                Text(buildAnnotatedString {
                    withStyle(SpanStyle(color = colors.accent)) { append(promotionText("1 分钱", "¥0.01")) }
                    append(promotionText("领 7 天会员", " for 7 days"))
                }, Modifier.semantics { heading() }, color = colors.ink, textAlign = TextAlign.Center,
                    fontSize = if (narrow) 27.sp else 32.sp, lineHeight = 42.sp, fontWeight = FontWeight.Bold)
            }
            Text(buildAnnotatedString {
                withStyle(SpanStyle(color = colors.muted, fontSize = 18.sp, fontWeight = FontWeight.Medium)) {
                    append(promotionText("含 ", "With "))
                }
                append(promotionText("1,000 积分", "1,000 credits"))
            }, Modifier.padding(top = if (compact) 6.dp else 10.dp), color = colors.accent, fontSize = 24.sp, lineHeight = 30.sp,
                textAlign = TextAlign.Center, fontWeight = FontWeight.Bold)

            Column(Modifier.padding(top = if (compact) 20.dp else 32.dp).fillMaxWidth().clip(RoundedCornerShape(26.dp))
                .background(if (dark) Color(0xFF1C1B2A) else Color.White)) {
                TrialBenefitsHeader(showCrown = !narrow, compact = compact)
                TrialFeatures(colors.ink, compact, largeText)
                HorizontalDivider(Modifier.padding(horizontal = 9.dp), color = divider)
                TrialQuotas(colors.accent, colors.muted, divider, compact, largeText)
            }
            Row(Modifier.padding(top = if (compact) 16.dp else 24.dp), verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                LobsterIcon(LobsterIconName.Computer, 16.dp, tint = drawerPalette().secondary)
                Text(promotionText("使用 LobsterAI 电脑版，处理文件更方便", "Work with files more easily on LobsterAI desktop"),
                    color = drawerPalette().secondary, fontSize = 11.5.sp, lineHeight = 17.sp, textAlign = TextAlign.Center)
            }
        }
    }
}

@Composable
private fun TrialStar(modifier: Modifier, tint: Color) {
    Icon(painterResource(R.drawable.trial_star), contentDescription = null, modifier = modifier, tint = tint)
}

@Composable
private fun TrialBenefitsHeader(showCrown: Boolean, compact: Boolean) {
    Row(Modifier.fillMaxWidth().clipToBounds().background(trialPurple).drawWithCache {
        val center = Offset(size.width, 0f)
        val line = Stroke(1.dp.toPx())
        onDrawBehind {
            drawCircle(Color.White.copy(alpha = .12f), 132.dp.toPx(), center, style = line)
            drawCircle(Color.White.copy(alpha = .10f), 110.dp.toPx(), center, style = line)
        }
    }.heightIn(min = 72.dp).padding(start = 22.dp, end = 10.dp), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f).padding(vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(promotionText("LobsterAI 标准版权益", "LobsterAI Standard"), Modifier.semantics { heading() },
                color = Color.White, fontSize = 18.sp, lineHeight = 24.sp, fontWeight = FontWeight.SemiBold)
            Text(promotionText("支持国内顶级模型，部分模型低至 7 折", "Save up to 30% with select Chinese AI models"),
                color = Color.White, fontSize = 12.5.sp, lineHeight = 18.sp)
        }
        if (showCrown) Image(painterResource(R.drawable.trial_crown), null,
            Modifier.width(if (compact) 68.dp else 84.dp).aspectRatio(240f / 195f))
    }
}

@Composable
private fun TrialFeatures(ink: Color, compact: Boolean, largeText: Boolean) {
    val features = listOf(
        R.drawable.trial_ppt to promotionText("制作 PPT", "Create slides"),
        R.drawable.trial_excel to promotionText("处理 Excel", "Edit Excel"),
        R.drawable.trial_data to promotionText("分析数据", "Analyze data"),
        R.drawable.trial_image to promotionText("生成图片", "Create images"),
        R.drawable.trial_video to promotionText("生成视频", "Create videos"),
        R.drawable.trial_code to promotionText("编写代码", "Write code"),
    )
    Column(Modifier.padding(horizontal = 8.dp, vertical = if (compact) 14.dp else 20.dp),
        verticalArrangement = Arrangement.spacedBy(if (compact) 12.dp else 18.dp)) {
        features.chunked(if (largeText) 2 else 3).forEach { row ->
            Row(Modifier.fillMaxWidth()) {
                row.forEach { (image, label) ->
                    Column(Modifier.weight(1f), horizontalAlignment = Alignment.CenterHorizontally) {
                        Image(painterResource(image), null, Modifier.size(60.dp, 54.dp))
                        Text(label, Modifier.padding(top = 5.dp), color = ink, textAlign = TextAlign.Center,
                            fontSize = 14.5.sp, lineHeight = 20.sp, fontWeight = FontWeight.SemiBold)
                    }
                }
            }
        }
    }
}

@Composable
private fun TrialQuotas(accent: Color, muted: Color, divider: Color, compact: Boolean, largeText: Boolean) {
    val quotas = listOf(
        promotionText("200 分钟", "200 min") to promotionText("每日语音输入", "Daily dictation"),
        promotionText("100 个", "100") to promotionText("文件分享", "File shares"),
        promotionText("5 个", "5") to promotionText("网站部署", "Website deploys"),
    )
    Column(Modifier.padding(horizontal = 8.dp, vertical = if (compact) 14.dp else 18.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp)) {
        quotas.chunked(if (largeText) 1 else 3).forEach { row ->
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                row.forEachIndexed { index, (amount, label) ->
                    if (index > 0) VerticalDivider(Modifier.height(30.dp), color = divider)
                    Column(Modifier.weight(1f).semantics(mergeDescendants = true) {},
                        horizontalAlignment = Alignment.CenterHorizontally) {
                        Text(buildAnnotatedString {
                            append(amount)
                            addStyle(SpanStyle(fontSize = 21.sp), 0, amount.takeWhile(Char::isDigit).length)
                        }, color = accent, fontSize = 12.sp, fontWeight = FontWeight.Bold,
                            lineHeight = 27.sp, textAlign = TextAlign.Center)
                        Text(label, Modifier.padding(top = 4.dp), color = muted, fontSize = 12.5.sp,
                            lineHeight = 18.sp, textAlign = TextAlign.Center, fontWeight = FontWeight.Medium)
                    }
                }
            }
        }
    }
}

@Composable
internal fun TrialRenewalNotice(offer: TrialOffer, checking: Boolean) {
    val monthly = "¥${offer.monthly}"
    val text = when {
        checking -> promotionText("正在核对续订价格…", "Checking renewal price…")
        offer.discount != null -> promotionText(
            "7 天后按${offer.discount.label}价 $monthly/月 自动续订标准版，可随时取消。续费优惠以当期员工资格为准。",
            "After 7 days, Standard auto-renews at $monthly/month (${offer.discount.label}) while eligible. Cancel anytime.")
        else -> promotionText("7 天后按 $monthly/月 自动续订标准版，可随时取消",
            "After 7 days, Standard auto-renews at $monthly/month. Cancel anytime.")
    }
    Text(text, Modifier.fillMaxWidth(), color = drawerPalette().secondary, fontSize = 11.5.sp,
        lineHeight = 17.sp, textAlign = TextAlign.Center)
}
