package com.youdao.lobsterai

import android.content.Intent
import android.graphics.Color
import androidx.core.content.FileProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

@RunWith(AndroidJUnit4::class)
class RemoteFilePreviewActivityTest {
    @get:org.junit.Rule val consent = ComposerAcceptedInstallationRule()

    @org.junit.Before fun bringAppToForeground() {
        // Android 16/OEM background-launch policy can otherwise block the private preview Activity.
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        instrumentation.uiAutomation.executeShellCommand("am start -W -n ${instrumentation.targetContext.packageName}/com.youdao.lobsterai.MainActivity").use { descriptor ->
            android.os.ParcelFileDescriptor.AutoCloseInputStream(descriptor).use { it.readBytes() }
        }
        instrumentation.waitForIdleSync()
    }

    @Test fun pdfPreviewSurvivesLayoutAndRecreation() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val target = instrumentation.targetContext
        val file = File(target.cacheDir, "remote-downloads/preview_smoke.pdf")
        file.parentFile?.mkdirs()
        file.writeBytes(twoPagePdf())
        val uri = FileProvider.getUriForFile(target, "${target.packageName}.fileprovider", file)
        val intent = RemoteFilePreviewActivity.intent(target, uri, "preview_smoke.pdf", "application/pdf")
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        val activity = instrumentation.startActivitySync(intent)
        instrumentation.waitForIdleSync()
        assertPagesReachable(instrumentation)
        assertFalse(activity.isFinishing)
        instrumentation.runOnMainSync { activity.recreate() }
        instrumentation.waitForIdleSync()
        assertPagesReachable(instrumentation)
        instrumentation.runOnMainSync { activity.finish() }
    }

    @Test fun htmlPreviewRunsInlineScriptInAnIsolatedPage() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val target = instrumentation.targetContext
        val file = File.createTempFile("interactive-", ".html", File(target.cacheDir, "remote-downloads").apply { mkdirs() })
        file.writeText("""<!doctype html><p id="status">Loading</p><script>
            document.getElementById("status").textContent = window.origin === "null" ? "Isolated script ready" : "Unexpected origin";
            </script>""")
        val uri = FileProvider.getUriForFile(target, "${target.packageName}.fileprovider", file)
        val activity = instrumentation.startActivitySync(RemoteFilePreviewActivity.intent(target, uri, file.name, "text/html")
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        try {
            val deadline = android.os.SystemClock.elapsedRealtime() + 8000
            while (findLabel("Isolated script ready") == null && android.os.SystemClock.elapsedRealtime() < deadline) {
                android.os.SystemClock.sleep(100)
            }
            assertTrue("Inline script should run in an opaque origin", findLabel("Isolated script ready") != null)
        } finally {
            instrumentation.runOnMainSync { activity.finish() }
            file.delete()
        }
    }

    @Test fun websitePackageLoadsRelativeStylesScriptsAndJson() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val target = instrumentation.targetContext
        val file = File.createTempFile("site-", ".zip", File(target.cacheDir, "remote-downloads").apply { mkdirs() })
        val html = """<meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="assets/site.css">
            <main><h1>本地网页预览</h1><p id="status">Loading</p></main><script type="module" src="assets/site.mjs"></script>"""
        val script = """Promise.all([fetch("assets/value.json").then(r=>r.json()),document.fonts.load("22px SiteFont")]).then(([v,fonts])=>{
            const p=document.querySelector("p"); if(fonts.length && getComputedStyle(p).color==="rgb(12, 34, 56)") p.textContent=v.label;
        });"""
        java.util.zip.ZipOutputStream(file.outputStream()).use { zip ->
            for ((name, text) in mapOf("index.html" to html, "assets/site.mjs" to script,
                "assets/site.css" to """@font-face{font-family:SiteFont;src:url(site.woff2)}body{font:16px sans-serif;padding:18px}
                    h1{font-size:24px}p{font:22px SiteFont;color:rgb(12,34,56)}""", "assets/value.json" to """{"label":"Bundle loaded"}""")) {
                zip.putNextEntry(java.util.zip.ZipEntry(name))
                zip.write(text.toByteArray()); zip.closeEntry()
            }
            zip.putNextEntry(java.util.zip.ZipEntry("assets/site.woff2"))
            target.assets.open("conversation-share/fonts/KaTeX_Main-Regular.woff2").use { it.copyTo(zip) }
            zip.closeEntry()
        }
        val digest = java.security.MessageDigest.getInstance("SHA-256").digest(html.toByteArray()).joinToString("") { "%02x".format(it) }
        val uri = FileProvider.getUriForFile(target, "${target.packageName}.fileprovider", file, "index.zip")
        val activity = instrumentation.startActivitySync(RemoteFilePreviewActivity.intent(target, uri, "index.zip",
            "application/zip", WebsiteEntry("index.html", html.toByteArray().size.toLong(), digest)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        try {
            val deadline = android.os.SystemClock.elapsedRealtime() + 10000
            while (findLabel("Bundle loaded") == null && android.os.SystemClock.elapsedRealtime() < deadline) {
                android.os.SystemClock.sleep(100)
            }
            assertTrue("Relative CSS, module, font and JSON should load", findLabel("Bundle loaded") != null)
            capturePreview("website")
        } finally {
            instrumentation.runOnMainSync { activity.finish() }
            file.delete()
        }
    }

    @Test fun markdownPreviewRendersTheHeadingWithoutSourceMarkers() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val target = instrumentation.targetContext
        val file = File(target.cacheDir, "remote-downloads/report.md")
        file.parentFile?.mkdirs()
        file.writeText("# Weather report\n\n| City | Forecast |\n| --- | --- |\n| Beijing | Snow |")
        val uri = FileProvider.getUriForFile(target, "${target.packageName}.fileprovider", file)
        val activity = instrumentation.startActivitySync(RemoteFilePreviewActivity.intent(target, uri, file.name, "text/plain")
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        fun hasHeading(view: android.view.View): Boolean = when (view) {
            is android.widget.TextView -> view.text.toString().trim() == "Weather report"
            is android.view.ViewGroup -> (0 until view.childCount).any { hasHeading(view.getChildAt(it)) }
            else -> false
        }
        try {
            val deadline = android.os.SystemClock.elapsedRealtime() + 5000
            var rendered = false
            while (!rendered && android.os.SystemClock.elapsedRealtime() < deadline) {
                instrumentation.runOnMainSync { rendered = hasHeading(activity.window.decorView) }
                if (!rendered) android.os.SystemClock.sleep(100)
            }
            assertTrue("Markdown heading should appear as formatted conversation text", rendered)
            val sourceLabel = if (L10n.languageTag == AppLanguage.ENGLISH.languageTag) "Source" else "源码"
            val moreLabel = if (L10n.languageTag == AppLanguage.ENGLISH.languageTag) "More actions" else "更多操作"
            org.junit.Assert.assertNull("File preview toolbar ends at Share", findLabel(moreLabel))
            val actionDeadline = android.os.SystemClock.elapsedRealtime() + 5000
            var action = findLabel(sourceLabel)
            while (action == null && android.os.SystemClock.elapsedRealtime() < actionDeadline) {
                android.os.SystemClock.sleep(80)
                action = findLabel(sourceLabel)
            }
            while (action != null && !action.isClickable) action = action.parent
            assertTrue("Source control should be clickable", action?.performAction(android.view.accessibility.AccessibilityNodeInfo.ACTION_CLICK) == true)
            val sourceDeadline = android.os.SystemClock.elapsedRealtime() + 5000
            while (findLabel("# Weather report") == null && android.os.SystemClock.elapsedRealtime() < sourceDeadline)
                android.os.SystemClock.sleep(80)
            assertTrue("Source view should show Markdown markers", findLabel("# Weather report") != null)
            org.junit.Assert.assertNull(findLabel(moreLabel))
            assertTrue("Source reader should label the language", findLabel("markdown") != null)
        } finally {
            instrumentation.runOnMainSync { activity.finish() }
            file.delete()
        }
    }

    @Test fun previewOnlyShowsLabelAndPreservesTextWithHtmlFilename() {
        checkArtifactPreview("report.html", "text/plain", "text", true,
            "环境配置示例\n\nAPP_ENV=staging\nPREVIEW_MODE=local".toByteArray(),
            listOf(previewCopyLabel(), "APP_ENV=staging"), "preview-copy")
    }

    @Test fun savingPreviewOnlyImagePreservesBytesAndLabelsThePhoto() {
        org.junit.Assume.assumeTrue(android.os.Build.VERSION.SDK_INT >= 29)
        val runner = InstrumentationRegistry.getInstrumentation()
        val context = runner.targetContext
        val bytes = context.resources.openRawResource(R.drawable.home_lobster_wave).use { it.readBytes() }
        val name = "插画-${System.nanoTime()}.png"
        val marked = previewExportName(name, previewCopyLabel())
        val collection = android.provider.MediaStore.Images.Media.EXTERNAL_CONTENT_URI
        val resolver = context.contentResolver
        fun saved(): android.net.Uri? = resolver.query(collection, arrayOf("_id"),
            "_display_name = ? AND is_pending = 0", arrayOf(marked), null)?.use {
            if (it.moveToFirst()) android.content.ContentUris.withAppendedId(collection, it.getLong(0)) else null
        }
        val save = if (L10n.languageTag == AppLanguage.ENGLISH.languageTag) "Save to photos" else "保存到相册"
        try {
            checkArtifactPreview(name, "image/png", "image", true, bytes, listOf(previewCopyLabel(), save), "preview-photo") {
                var button = findLabel(save)
                while (button != null && !button.isClickable) button = button.parent
                assertTrue(button?.performAction(android.view.accessibility.AccessibilityNodeInfo.ACTION_CLICK) == true)
                val deadline = android.os.SystemClock.elapsedRealtime() + 8000
                while (saved() == null && android.os.SystemClock.elapsedRealtime() < deadline) android.os.SystemClock.sleep(100)
                val photo = requireNotNull(saved())
                org.junit.Assert.assertArrayEquals(bytes, resolver.openInputStream(photo)!!.use { it.readBytes() })
            }
        } finally { saved()?.let { resolver.delete(it, null, null) } }
    }

    @Test fun textWithWrappedVideoNameStillOpensAsText() {
        val text = "This is a transcript, not video data."
        checkArtifactPreview("meeting.mov.download.txt", "text/plain", "text", false,
            text.toByteArray(), listOf(text), "wrapped-name-text")
    }

    @Test fun wavAttachmentStillPlaysInTheAudioPreview() {
        val samples = 16000
        val wav = java.nio.ByteBuffer.allocate(44 + samples * 2).order(java.nio.ByteOrder.LITTLE_ENDIAN).apply {
            put("RIFF".toByteArray()); putInt(capacity() - 8); put("WAVEfmt ".toByteArray()); putInt(16)
            putShort(1); putShort(1); putInt(8000); putInt(16000); putShort(2); putShort(16)
            put("data".toByteArray()); putInt(samples * 2)
        }.array()
        val runner = InstrumentationRegistry.getInstrumentation()
        val ctx = runner.targetContext
        val dir = File(ctx.cacheDir, "remote-downloads").apply { mkdirs() }
        val file = File.createTempFile("audio-", ".wav", dir)
        file.writeBytes(wav)
        val uri = FileProvider.getUriForFile(ctx, "${ctx.packageName}.fileprovider", file)
        val activity = runner.startActivitySync(RemoteFilePreviewActivity.intent(ctx, uri, file.name, "audio/wav")
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        try {
            val label = if (L10n.languageTag == AppLanguage.ENGLISH.languageTag) "Play" else "点击播放"
            val deadline = android.os.SystemClock.elapsedRealtime() + 8000
            var button = findLabel(label)
            while (button == null && android.os.SystemClock.elapsedRealtime() < deadline) {
                android.os.SystemClock.sleep(100)
                button = findLabel(label)
            }
            while (button != null && !button.isClickable) button = button.parent
            assertTrue(button?.performAction(android.view.accessibility.AccessibilityNodeInfo.ACTION_CLICK) == true)
            fun findPlayer(view: android.view.View): android.widget.VideoView? {
                if (view is android.widget.VideoView) return view
                if (view is android.view.ViewGroup) for (i in 0 until view.childCount) {
                    findPlayer(view.getChildAt(i))?.let { return it }
                }
                return null
            }
            var played = false
            val playDeadline = android.os.SystemClock.elapsedRealtime() + 6000
            while (!played && android.os.SystemClock.elapsedRealtime() < playDeadline) {
                runner.runOnMainSync { played = (findPlayer(activity.window.decorView)?.currentPosition ?: 0) > 0 }
                android.os.SystemClock.sleep(80)
            }
            assertTrue("Audio playhead should advance", played)
        } finally {
            runner.runOnMainSync { activity.finish() }
            file.delete()
        }
    }

    @Test fun portraitVideoFitsThePageAndPlaysInsideOpaqueMargins() = checkPortraitVideo("portrait.mp4", "video/mp4")

    @Test fun downloadedVideoWithTextSuffixPlaysFromItsVideoTrack() =
        checkPortraitVideo("portrait.mov.download.txt", "text/plain")

    private fun checkPortraitVideo(displayName: String, mime: String) {
        val runner = InstrumentationRegistry.getInstrumentation()
        val context = runner.targetContext
        val dir = File(context.cacheDir, "remote-downloads").apply { mkdirs() }
        val file = File.createTempFile("portrait-", ".mp4", dir)
        runner.context.assets.open("portrait-preview.mp4").use { input -> file.outputStream().use(input::copyTo) }
        val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
        val activity = runner.startActivitySync(RemoteFilePreviewActivity.intent(context, uri, displayName, mime)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        try {
            val label = L10n.source("播放")
            val deadline = android.os.SystemClock.elapsedRealtime() + 8000
            while (findLabel(label) == null && android.os.SystemClock.elapsedRealtime() < deadline) android.os.SystemClock.sleep(100)
            val button = requireNotNull(findLabel(label))
            fun find(view: android.view.View): VideoAttachmentPlayer? {
                if (view is VideoAttachmentPlayer) return view
                if (view is android.view.ViewGroup) for (i in 0 until view.childCount) find(view.getChildAt(i))?.let { return it }
                return null
            }
            lateinit var player: VideoAttachmentPlayer
            val origin = IntArray(2)
            val picture = android.graphics.Rect()
            runner.runOnMainSync {
                player = requireNotNull(find(activity.window.decorView))
                player.getLocationOnScreen(origin)
                val texture = player.getChildAt(0)
                texture.getHitRect(picture)
                org.junit.Assert.assertEquals(90.0 / 220, picture.width().toDouble() / picture.height(), 0.002)
                assertTrue("Video should fit the full available height", picture.height() == player.height)
                assertTrue("Portrait video should be centered", kotlin.math.abs(picture.centerX() - player.width / 2) <= 1)
            }
            // Decoder preparation can finish before the first frame reaches the window.
            val frameDeadline = android.os.SystemClock.elapsedRealtime() + 5000
            var frameVisible = false
            while (!frameVisible && android.os.SystemClock.elapsedRealtime() < frameDeadline) {
                val frame = runner.uiAutomation.takeScreenshot()
                try {
                    frameVisible = (picture.left + 10 until picture.right - 10 step 19).any { x ->
                        (picture.top + 10 until picture.centerY() - 100 step 19).any { y ->
                            val pixel = frame.getPixel(origin[0] + x, origin[1] + y)
                            Color.red(pixel) + Color.green(pixel) + Color.blue(pixel) > 120
                        }
                    }
                } finally { frame.recycle() }
                if (!frameVisible) android.os.SystemClock.sleep(100)
            }
            assertTrue("Poster frame should be visible before playback", frameVisible)
            capturePreview("portrait-video")
            val screen = runner.uiAutomation.takeScreenshot()
            try {
                for (y in picture.top + 8 until picture.bottom - 8 step 23) {
                    for (x in 1 until picture.left step 3) {
                        org.junit.Assert.assertEquals(Color.BLACK, screen.getPixel(origin[0] + x, origin[1] + y))
                    }
                }
            } finally { screen.recycle() }
            assertTrue(button.performAction(android.view.accessibility.AccessibilityNodeInfo.ACTION_CLICK))
            android.os.SystemClock.sleep(650)
            runner.runOnMainSync {
                assertTrue(player.isPlaying())
                assertTrue(player.getCurrentPosition() > 0)
                player.pause()
                assertFalse(player.isPlaying())
                player.seekTo(2400)
            }
            if (android.os.Build.VERSION.SDK_INT >= 26) {
                runner.waitForIdleSync()
                val seekDeadline = android.os.SystemClock.elapsedRealtime() + 3000
                var position = 0
                while (position < 2200 && android.os.SystemClock.elapsedRealtime() < seekDeadline) {
                    runner.runOnMainSync { position = player.getCurrentPosition() }
                    android.os.SystemClock.sleep(50)
                }
                assertTrue("Seek should move the paused playhead", position in 2200..2600)
            }
        } finally {
            runner.runOnMainSync { activity.finish() }
            file.delete()
        }
    }

    @Test fun unsupportedVideoOffersSaveAndExternalViewer() {
        val english = L10n.languageTag == AppLanguage.ENGLISH.languageTag
        val save = if (english) "Save to Files" else "保存到“文件”"
        val open = if (english) "Open in another app" else "用其他 App 打开"
        val runner = InstrumentationRegistry.getInstrumentation()
        val context = runner.targetContext
        val bytes = byteArrayOf(0, 1, 2)
        val dir = File(context.cacheDir, "remote-downloads").apply { mkdirs() }
        val destination = File.createTempFile("saved-video-", ".mp4", dir)
        val destinationUri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", destination)
        val actions = java.util.concurrent.LinkedBlockingQueue<Intent>()
        val monitor = object : android.app.Instrumentation.ActivityMonitor() {
            override fun onStartActivity(intent: Intent): android.app.Instrumentation.ActivityResult? {
                if (intent.action !in setOf(Intent.ACTION_CREATE_DOCUMENT, Intent.ACTION_VIEW)) return null
                actions.offer(intent)
                return android.app.Instrumentation.ActivityResult(android.app.Activity.RESULT_OK, Intent().setData(destinationUri))
            }
        }
        runner.addMonitor(monitor)
        try {
            checkArtifactPreview("walkthrough.mp4", "video/mp4", "video", false, bytes,
                listOf(if (english) "This device cannot play this video codec." else "此设备暂不支持该视频编码。", save, open), "video-fallback") {
                fun tap(label: String): Intent {
                    var button = findLabel(label)
                    while (button != null && !button.isClickable) button = button.parent
                    assertTrue(button?.performAction(android.view.accessibility.AccessibilityNodeInfo.ACTION_CLICK) == true)
                    return requireNotNull(actions.poll(5, java.util.concurrent.TimeUnit.SECONDS))
                }
                val picker = tap(save)
                org.junit.Assert.assertEquals(Intent.ACTION_CREATE_DOCUMENT, picker.action)
                org.junit.Assert.assertEquals("walkthrough.mp4", picker.getStringExtra(Intent.EXTRA_TITLE))
                org.junit.Assert.assertEquals("video/mp4", picker.type)
                val deadline = android.os.SystemClock.elapsedRealtime() + 5000
                while (destination.length() != bytes.size.toLong() && android.os.SystemClock.elapsedRealtime() < deadline)
                    android.os.SystemClock.sleep(50)
                org.junit.Assert.assertArrayEquals(bytes, destination.readBytes())
                val viewer = tap(open)
                org.junit.Assert.assertEquals(Intent.ACTION_VIEW, viewer.action)
                org.junit.Assert.assertEquals("video/mp4", viewer.type)
                assertTrue(viewer.flags and Intent.FLAG_GRANT_READ_URI_PERMISSION != 0)
                org.junit.Assert.assertArrayEquals(bytes, context.contentResolver.openInputStream(requireNotNull(viewer.data))!!.use { it.readBytes() })
            }
        } finally {
            runner.removeMonitor(monitor)
            destination.delete()
        }
    }

    private fun checkArtifactPreview(name: String, mime: String, kind: String, copyOnly: Boolean, bytes: ByteArray,
        labels: List<String>, screenshot: String, verify: () -> Unit = {}) {
        val runner = InstrumentationRegistry.getInstrumentation()
        val context = runner.targetContext
        val dir = File(context.cacheDir, "remote-downloads").apply { mkdirs() }
        val file = File.createTempFile("preview-", "." + name.substringAfterLast('.'), dir).apply { writeBytes(bytes) }
        val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file,
            if (copyOnly) previewExportName(name, previewCopyLabel()) else name)
        val activity = runner.startActivitySync(RemoteFilePreviewActivity.intent(context, uri, name, mime,
            previewKind = kind, copyOnly = copyOnly, sizeBytes = bytes.size.toLong()).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        try {
            labels.forEach { label ->
                val deadline = android.os.SystemClock.elapsedRealtime() + 8000
                while (findLabel(label) == null && android.os.SystemClock.elapsedRealtime() < deadline) android.os.SystemClock.sleep(100)
                assertTrue("Expected $label", findLabel(label) != null)
            }
            capturePreview(screenshot)
            verify()
        } finally {
            runner.runOnMainSync { activity.finish() }
            file.delete()
        }
    }

    private fun capturePreview(name: String) {
        if (InstrumentationRegistry.getArguments().getString("screenshots") != "true") return
        val runner = InstrumentationRegistry.getInstrumentation()
        val bitmap = runner.uiAutomation.takeScreenshot()
        try {
            File(runner.targetContext.cacheDir, "$name.png").outputStream().use {
                check(bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it))
            }
        } finally { bitmap.recycle() }
    }

    private fun findLabel(value: String): android.view.accessibility.AccessibilityNodeInfo? {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        if (android.os.Build.VERSION.SDK_INT >= 33) instrumentation.uiAutomation.clearCache()
        fun find(node: android.view.accessibility.AccessibilityNodeInfo?): android.view.accessibility.AccessibilityNodeInfo? {
            if (node == null || node.text?.toString()?.contains(value) == true || node.contentDescription?.toString() == value) return node
            for (i in 0 until node.childCount) find(node.getChild(i))?.let { return it }
            return null
        }
        return find(instrumentation.uiAutomation.rootInActiveWindow)
    }

    @Test fun markdownAboveRenderingLimitOpensInSourceOnlyMode() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val target = instrumentation.targetContext
        val file = File(target.cacheDir, "remote-downloads/large-report.md")
        file.parentFile?.mkdirs()
        file.bufferedWriter().use { writer ->
            val row = "段".repeat(900)
            repeat(400) { writer.appendLine(row) }
        }
        val uri = FileProvider.getUriForFile(target, "${target.packageName}.fileprovider", file)
        val activity = instrumentation.startActivitySync(RemoteFilePreviewActivity.intent(target, uri, file.name, "text/markdown")
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        try {
            val deadline = android.os.SystemClock.elapsedRealtime() + 10000
            while (findLabel("markdown") == null && android.os.SystemClock.elapsedRealtime() < deadline)
                android.os.SystemClock.sleep(80)
            assertTrue("Large Markdown should open in the source reader", findLabel("markdown") != null)
            val english = L10n.languageTag == AppLanguage.ENGLISH.languageTag
            org.junit.Assert.assertNull(findLabel(if (english) "Source" else "源码"))
            org.junit.Assert.assertNull(findLabel(if (english) "Rendered" else "排版"))
        } finally {
            instrumentation.runOnMainSync { activity.finish() }
            file.delete()
        }
    }

    @Test fun unreadableMarkdownOffersExternalOpenWithoutSourceToggle() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val target = instrumentation.targetContext
        val file = File(target.cacheDir, "remote-downloads/missing-${System.nanoTime()}.md")
        val uri = FileProvider.getUriForFile(target, "${target.packageName}.fileprovider", file)
        val activity = instrumentation.startActivitySync(RemoteFilePreviewActivity.intent(target, uri, file.name, "text/markdown")
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        try {
            val english = L10n.languageTag == AppLanguage.ENGLISH.languageTag
            val external = if (english) "Open in another app" else "用其他 App 打开"
            val deadline = android.os.SystemClock.elapsedRealtime() + 5000
            while (findLabel(external) == null && android.os.SystemClock.elapsedRealtime() < deadline)
                android.os.SystemClock.sleep(80)
            assertTrue(findLabel(external) != null)
            org.junit.Assert.assertNull(findLabel(if (english) "Source" else "源码"))
            assertTrue(findLabel(if (english) "Share" else "分享") != null)
        } finally {
            instrumentation.runOnMainSync { activity.finish() }
        }
    }

    @Test fun imagePreviewUsesZoomViewAndPreservesDecodedImage() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val target = instrumentation.targetContext
        val file = File(target.cacheDir, "remote-downloads/zoom_smoke.png")
        file.parentFile?.mkdirs()
        val bitmap = android.graphics.Bitmap.createBitmap(800, 400, android.graphics.Bitmap.Config.ARGB_8888)
        bitmap.eraseColor(Color.GREEN)
        file.outputStream().use { bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it) }
        bitmap.recycle()
        val uri = FileProvider.getUriForFile(target, "${target.packageName}.fileprovider", file)
        val activity = instrumentation.startActivitySync(
            RemoteFilePreviewActivity.intent(target, uri, "zoom_smoke.png", "image/png")
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        fun find(view: android.view.View): RemoteZoomImageView? {
            if (view is RemoteZoomImageView) return view
            if (view is android.view.ViewGroup) for (index in 0 until view.childCount) {
                find(view.getChildAt(index))?.let { return it }
            }
            return null
        }
        try {
            var preview: RemoteZoomImageView? = null
            for (attempt in 0 until 30) {
                instrumentation.waitForIdleSync()
                instrumentation.runOnMainSync { preview = find(activity.window.decorView) }
                if (preview != null) break
                Thread.sleep(100)
            }
            org.junit.Assert.assertNotNull("File image must use the shared zoom view", preview)
            instrumentation.runOnMainSync {
                val view = checkNotNull(preview)
                org.junit.Assert.assertNotNull(view.drawable)
                val start = android.os.SystemClock.uptimeMillis()
                for (offset in listOf(0L, 100L)) {
                    for ((index, action) in listOf(android.view.MotionEvent.ACTION_DOWN, android.view.MotionEvent.ACTION_UP).withIndex()) {
                        val event = android.view.MotionEvent.obtain(start + offset, start + offset + index * 20,
                            action, view.width / 2f, view.height / 2f, 0)
                        view.dispatchTouchEvent(event); event.recycle()
                    }
                }
                org.junit.Assert.assertEquals(2.5f, view.transform.zoom, 0.01f)
            }
        } finally {
            instrumentation.runOnMainSync { activity.finish() }
            file.delete()
        }
    }

    @Test fun leftEdgeSwipeDismissesFilePreview() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val target = instrumentation.targetContext
        val file = File(target.cacheDir, "remote-downloads/swipe_smoke.txt")
        file.parentFile?.mkdirs()
        file.writeText("Swipe back preview test content\n".repeat(40))
        val uri = FileProvider.getUriForFile(target, "${target.packageName}.fileprovider", file)
        val activity = instrumentation.startActivitySync(
            RemoteFilePreviewActivity.intent(target, uri, file.name, "text/plain")
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        try {
            instrumentation.waitForIdleSync()
            android.os.SystemClock.sleep(300)
            var width = 0
            var height = 0
            instrumentation.runOnMainSync {
                width = activity.window.decorView.width
                height = activity.window.decorView.height
            }
            val now = android.os.SystemClock.uptimeMillis()
            fun inject(action: Int, x: Float, time: Long) {
                val event = android.view.MotionEvent.obtain(now, time, action, x, height * 0.5f, 0).apply {
                    source = android.view.InputDevice.SOURCE_TOUCHSCREEN
                }
                try {
                    assertTrue(instrumentation.uiAutomation.injectInputEvent(event, true))
                } finally {
                    event.recycle()
                }
            }
            // Exercise the app's 28dp drag region, clear of the OEM system back strip.
            val startX = 26f * target.resources.displayMetrics.density
            inject(android.view.MotionEvent.ACTION_DOWN, startX, now)
            for (step in 1..14) {
                android.os.SystemClock.sleep(16)
                inject(android.view.MotionEvent.ACTION_MOVE, startX + width * 0.48f * step / 14f, android.os.SystemClock.uptimeMillis())
            }
            inject(android.view.MotionEvent.ACTION_UP, width * 0.5f, android.os.SystemClock.uptimeMillis())
            val deadline = android.os.SystemClock.elapsedRealtime() + 5000
            while (!activity.isFinishing && !activity.isDestroyed && android.os.SystemClock.elapsedRealtime() < deadline) {
                android.os.SystemClock.sleep(50)
            }
            assertTrue("Left-edge swipe should close file preview", activity.isFinishing || activity.isDestroyed)
        } finally {
            instrumentation.runOnMainSync { if (!activity.isFinishing) activity.finish() }
            file.delete()
        }
    }

    private fun twoPagePdf(): ByteArray {
        val green = "0 0.8 0 rg 0 0 612 792 re f"
        val blue = "0 0 0.8 rg 0 0 612 792 re f"
        fun stream(content: String) =
            "<< /Length ${content.length} >>\nstream\n$content\nendstream"
        val objects = listOf(
            "<< /Type /Catalog /Pages 2 0 R >>",
            "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>",
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << >> /Contents 5 0 R >>",
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << >> /Contents 6 0 R >>",
            stream(green), stream(blue),
        )
        val pdf = StringBuilder("%PDF-1.4\n")
        val offsets = mutableListOf(0)
        objects.forEachIndexed { index, obj ->
            offsets += pdf.length
            pdf.append("${index + 1} 0 obj\n$obj\nendobj\n")
        }
        val xref = pdf.length
        pdf.append("xref\n0 ${offsets.size}\n0000000000 65535 f \n")
        offsets.drop(1).forEach { offset ->
            pdf.append(String.format(java.util.Locale.ROOT, "%010d 00000 n \n", offset))
        }
        pdf.append("trailer\n<< /Size ${offsets.size} /Root 1 0 R >>\n")
        pdf.append("startxref\n$xref\n%%EOF\n")
        return pdf.toString().toByteArray(Charsets.US_ASCII)
    }

    private fun assertPagesReachable(instrumentation: android.app.Instrumentation) {
        val automation = instrumentation.uiAutomation
        for (targetPage in 0..1) {
            var visible = false
            for (attempt in 0 until 20) {
                Thread.sleep(150)
                val screenshot = automation.takeScreenshot()
                val x = screenshot.width / 2
                val top = screenshot.height / 4
                val bottom = screenshot.height * 85 / 100
                val colors = (top..bottom step 16).map { screenshot.getPixel(x, it) }
                screenshot.recycle()
                val green = colors.any { Color.green(it) > maxOf(Color.red(it), Color.blue(it)) + 70 }
                val blue = colors.any { Color.blue(it) > maxOf(Color.red(it), Color.green(it)) + 70 }
                if (if (targetPage == 0) green else blue) {
                    visible = true
                    break
                }
                // Landscape may show only part of one page. Also handle a restored scroll position.
                if (green || blue) {
                    val from = if (targetPage == 0) top else bottom
                    val to = if (targetPage == 0) bottom else top
                    android.os.ParcelFileDescriptor.AutoCloseInputStream(
                        automation.executeShellCommand("input swipe $x $from $x $to 250"),
                    ).use { it.readBytes() }
                }
            }
            assertTrue("PDF page ${targetPage + 1} should be reachable after rendering", visible)
        }
    }
}
