package com.youdao.lobsterai

import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.unit.Dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner

@Composable
internal fun ExpertAvatarView(icon: String, size: Dp, store: ExpertAvatarStore = ExpertAvatarStore.get(LocalContext.current)) {
    val scope = store.scope
    val catalogRevision = store.catalogRevision
    val imageRevision = store.imageRevision
    // Retain the visible bitmap through cache eviction, but never through a key/environment change.
    var displayed by remember(icon, scope) { mutableStateOf(store.image(icon)) }
    val available = store.imageUrl(icon) != null
    LaunchedEffect(icon, scope, catalogRevision) {
        if (store.imageUrl(icon) == null) displayed = null
        store.image(icon)?.let { displayed = it }
        store.load(icon)
    }
    LaunchedEffect(icon, scope, imageRevision) {
        // Another image finishing must not trigger a network load for an evicted entry.
        store.image(icon)?.let { displayed = it }
    }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    DisposableEffect(lifecycle, icon, store) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) store.load(icon)
        }
        lifecycle.addObserver(observer)
        onDispose { lifecycle.removeObserver(observer) }
    }
    val modifier = Modifier.size(size).clip(CircleShape)
    val bitmap = if (available) displayed else null
    if (bitmap != null) Image(bitmap.asImageBitmap(), contentDescription = null, modifier = modifier, contentScale = ContentScale.Crop)
    else Image(painterResource(R.drawable.agent_expert_default), contentDescription = null, modifier = modifier, contentScale = ContentScale.Crop)
}
