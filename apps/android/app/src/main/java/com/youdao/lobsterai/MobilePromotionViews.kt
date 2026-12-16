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
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.layout.ContentScale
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

@Composable
internal fun TrialEntry(language: AppLanguage, compact: Boolean, onClick: () -> Unit) {
    val dark = isLobsterInDarkTheme()
    val ink = if (dark) Color(0xFFFFE7BC) else Color(0xFF532B08)
    val secondary = if (dark) Color(0xFFF4CD92) else Color(0xFF724213)
    val gold = Brush.horizontalGradient(
        if (dark) listOf(Color(0xFF382A1D), Color(0xFF543619))
        else listOf(Color(0xFFFFF2D6), Color(0xFFFFD995))
    )
    val title = storageText("¥0.01 解锁 1000 积分", "1,000 credits for ¥0.01", language)
    val terms = storageText("体验 7 天标准版，之后按月自动续订", "7 days of Standard, then renews monthly", language)
    if (compact) {
        Box(Modifier.clip(RoundedCornerShape(22.dp)).clickable(role = Role.Button, onClick = onClick)
            .heightIn(min = 48.dp), contentAlignment = Alignment.Center) {
            Row(Modifier.background(gold, RoundedCornerShape(22.dp))
                .border(.5.dp, secondary.copy(alpha = .18f), RoundedCornerShape(22.dp))
                .padding(start = 14.dp, end = 10.dp, top = 9.dp, bottom = 9.dp),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(title, Modifier.weight(1f, fill = false).clearAndSetSemantics { contentDescription = "$title. $terms" },
                    color = ink, style = LobsterTypography.Emphasis, fontWeight = FontWeight.SemiBold)
                LobsterIcon(LobsterIconName.ChevronRight, 14.dp, tint = ink)
            }
        }
    } else {
        Row(Modifier.fillMaxWidth().background(gold).clickable(role = Role.Button, onClick = onClick)
            .padding(horizontal = 16.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            LobsterIcon(LobsterIconName.GiftFilled, 24.dp, tint = secondary)
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                Text(title, style = LobsterTypography.CardTitle, color = ink, fontWeight = FontWeight.Bold)
                Text(terms, style = LobsterTypography.Caption, color = secondary)
            }
            Box(Modifier.size(28.dp).background(ink, CircleShape), contentAlignment = Alignment.Center) {
                LobsterIcon(LobsterIconName.ArrowRight, 16.dp, tint = if (dark) Color(0xFF382A1D) else Color.White)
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

@Composable
internal fun MobileTopBanner(promotions: MobilePromotions, open: (String) -> Unit) {
    val ad = promotions.top ?: return
    val image = key(ad.key) { rememberAdImage(ad.image) }
    if (image == null && ad.image.isNotEmpty()) return
    key(ad.key) {
        Box(Modifier.padding(horizontal = 16.dp, vertical = 6.dp).clip(RoundedCornerShape(15.dp))) {
            Box(Modifier.clickable(role = Role.Button) { open(ad.link) }) { Artwork(ad, image) }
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
        fun finish(link: String = "") {
            promotions.close(ad)
            if (link.isNotEmpty()) open(link)
        }
        LobsterBottomSheet(onDismissRequest = { finish() }, modifier = Modifier.padding(8.dp),
            sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
            shape = RoundedCornerShape(26.dp), dragHandle = null) {
            LaunchedEffect(ad.key) { promotions.mark(ad) }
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
                    Button(onClick = { finish(ad.link) }, modifier = Modifier.fillMaxWidth().heightIn(min = 50.dp),
                        shape = RoundedCornerShape(15.dp), colors = primaryActionButtonColors()) {
                        Text(ad.primary.ifBlank { promotionText("查看详情", "View details") }, style = LobsterTypography.CardTitle)
                    }
                    if (ad.secondary.isNotBlank()) {
                        Spacer(Modifier.height(12.dp))
                        Button(onClick = { finish(ad.secondaryLink) }, modifier = Modifier.fillMaxWidth().heightIn(min = 50.dp),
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
            .navigationContentInset().padding(horizontal = 20.dp, vertical = 12.dp),
            verticalArrangement = Arrangement.SpaceBetween, horizontalAlignment = Alignment.CenterHorizontally) {
            // Keep recovery mounted even if WeChat returns to a recreated Activity after eligibility ended.
            checkout(offer?.let {
                PurchasePlan(it.planId, promotionText("标准版体验", "Standard trial"), "¥0.01", "1000",
                    null, null, 0, emptyList(), trial = it)
            })
        }
    }
}

private fun Modifier.trialBackground() = background(Color(0xFF5927F5)).drawWithCache {
    val pink = Brush.radialGradient(
        .04f to Color(0xDBD414EB), .43f to Color(0x8FD414EB), .90f to Color(0x00D414EB),
        center = Offset.Zero, radius = 1f
    )
    val blue = Brush.radialGradient(
        0f to Color(0xC731E1FF), .47f to Color(0x8052B9FF), .88f to Color(0x0052B9FF),
        center = Offset.Zero, radius = 1f
    )
    val w = size.width
    val h = size.height
    onDrawBehind {
        withTransform({ translate(.56f * w, -.04f * h); scale(.64f * w, 1.08f * h, Offset.Zero) }) {
            drawCircle(pink, radius = 1f, center = Offset.Zero)
        }
        withTransform({ translate(.17f * w, 1.14f * h); scale(.66f * w, .88f * h, Offset.Zero) }) {
            drawCircle(blue, radius = 1f, center = Offset.Zero)
        }
    }
}

@Composable
internal fun TrialOfferCard(offer: TrialOffer, renewalCredits: String?, checking: Boolean) {
    val colors = drawerPalette()
    Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(20.dp)).background(colors.iconSurface)) {
        BoxWithConstraints(Modifier.fillMaxWidth().trialBackground()) {
            val fontScale = LocalDensity.current.fontScale
            val artWidth = minOf(maxWidth * .41f, maxWidth - 32.dp - 152.dp * fontScale, 142.dp)
            val showArt = artWidth >= 84.dp && fontScale <= 1.2f
            Column(Modifier.fillMaxWidth().heightIn(min = 172.dp)
                .padding(start = 20.dp, top = 38.dp, bottom = if (showArt) 12.dp else 32.dp)) {
                Text(buildAnnotatedString {
                    append(promotionText("¥0.01 解锁 ", "¥0.01 for "))
                    withStyle(SpanStyle(color = Color(0xFFE5FF57))) {
                        append(promotionText("1,000 积分", "1,000 credits"))
                    }
                }, Modifier.padding(end = 20.dp), color = Color.White,
                    style = LobsterTypography.SectionTitle, fontWeight = FontWeight.Bold)
                Row(Modifier.fillMaxWidth().padding(top = 4.dp, end = if (showArt) 6.dp else 20.dp),
                    horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(promotionText("畅享 7 天标准版权益", "7 days of Standard"),
                        Modifier.weight(1f).padding(top = 10.dp), color = Color.White, style = LobsterTypography.CardTitle)
                    if (showArt) {
                        Image(painterResource(R.drawable.trial_benefits), contentDescription = null,
                            modifier = Modifier.width(artWidth).aspectRatio(260f / 160f))
                    }
                }
            }
        }
        Column(Modifier.fillMaxWidth().padding(20.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(promotionText("活动说明", "Trial details"), Modifier.semantics { heading() },
                style = LobsterTypography.CardTitle, color = colors.primary)
            Text(promotionText("仅限未付费账号参与，每个账号限 1 次。积分有效期 7 天。",
                "Only accounts with no previous payments are eligible. One trial per account. Credits are valid for 7 days."),
                style = LobsterTypography.SecondaryBody, lineHeight = 22.sp, color = colors.accountSecondary)
            Text(if (checking) promotionText("正在核对续订价格和每月积分…", "Checking the renewal price and monthly credits…")
                else trialRenewalTerms(offer, renewalCredits),
                style = LobsterTypography.SecondaryBody, lineHeight = 22.sp, color = colors.accountSecondary)
        }
    }
}

private fun trialRenewalTerms(offer: TrialOffer, renewalCredits: String?): String {
    val monthly = "¥${offer.monthly}"
    val credits = renewalCredits?.let { promotionText("，每月获得 $it", " with $it each month") }.orEmpty()
    offer.discount?.let {
        return promotionText("体验到期后按${it.label}价 $monthly/月自动续订标准版$credits，可随时取消。续费优惠以当期员工资格为准。",
            "After the trial, Standard renews at $monthly/month (${it.label}) while eligible$credits. Cancel anytime.")
    }
    return promotionText("到期后将以 $monthly/月 自动续订标准版$credits；可随时取消。",
        "After the trial, Standard renews automatically at $monthly/month$credits. Cancel anytime.")
}
