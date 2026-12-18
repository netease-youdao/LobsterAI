package com.youdao.lobsterai

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.youdao.lobsterai.auth.AuthSmsRequired

@Composable
internal fun LoginSmsDialog(challenge: AuthSmsRequired, busy: Boolean, error: String?, onCancel: () -> Unit, onConfirm: () -> Unit) {
            LobsterDialog(onDismissRequest = { if (!busy) { onCancel() } }) {
                Surface(shape = RoundedCornerShape(14.dp), color = modalSurfaceColor(),
                    contentColor = MaterialTheme.colorScheme.onSurface, border = BorderStroke(1.dp, modalBorderColor())) {
                    Column(Modifier.width(280.dp)) {
                        Column(Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()).padding(16.dp),
                            horizontalAlignment = Alignment.CenterHorizontally) {
                            Text("短信验证",
                                Modifier.fillMaxWidth(),
                                textAlign = TextAlign.Center,
                                style = LobsterTypography.CardTitle)
                            Spacer(Modifier.height(6.dp))
                            androidx.compose.foundation.text.selection.SelectionContainer {
                                Text("验证码发送次数已达上限，请使用当前手机号向 ${challenge.number} 发送短信“${challenge.body}”，发送后点击“我已发送”继续验证。",
                                    Modifier.fillMaxWidth(),
                                    textAlign = TextAlign.Center,
                                    style = LobsterTypography.SecondaryBody)
                            }
                            error?.let {
                                Text(it,
                                    color = MaterialTheme.colorScheme.error,
                                    textAlign = TextAlign.Center,
                                    modifier = Modifier.padding(top = 12.dp),
                                    style = LobsterTypography.SecondaryBody)
                            }
                        }
                        Box(Modifier.fillMaxWidth().height(0.5.dp).background(MaterialTheme.colorScheme.outlineVariant))
                        Row(Modifier.fillMaxWidth().padding(12.dp), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                            TextButton(onClick = { onCancel() }, enabled = !busy,
                                modifier = Modifier.weight(1f).heightIn(min = 48.dp), shape = RoundedCornerShape(12.dp)) {
                                Text("取消", style = LobsterTypography.ButtonLabel)
                            }
                            Button(onClick = onConfirm, enabled = !busy,
                                contentPadding = PaddingValues(horizontal = 12.dp, vertical = 8.dp),
                                colors = ButtonDefaults.buttonColors(containerColor = MaterialTheme.colorScheme.inverseSurface,
                                    contentColor = MaterialTheme.colorScheme.inverseOnSurface),
                                modifier = Modifier.weight(1f).heightIn(min = 48.dp), shape = RoundedCornerShape(12.dp)) {
                                Text(if (busy) "正在验证…" else "我已发送", style = LobsterTypography.ButtonLabel)
                            }
                        }
                    }
                }
            }
}
