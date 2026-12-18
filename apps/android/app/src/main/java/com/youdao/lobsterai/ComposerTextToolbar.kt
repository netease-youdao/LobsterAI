package com.youdao.lobsterai

import android.util.Log
import android.view.ActionMode
import android.view.Menu
import android.view.MenuItem
import android.view.View
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.platform.TextToolbar
import androidx.compose.ui.platform.TextToolbarStatus

/** Adds draft editing actions while retaining Compose's own clipboard callbacks. */
internal class ComposerTextToolbar(private val view: View, private val fallback: TextToolbar) : TextToolbar {
    var onSelect: (() -> Unit)? = null
    var onNewline: (() -> Unit)? = null
    private var mode: ActionMode? = null
    private var usingFallback = false
    private var anchor = Rect.Zero
    private var copy: (() -> Unit)? = null
    private var paste: (() -> Unit)? = null
    private var cut: (() -> Unit)? = null
    private var selectAll: (() -> Unit)? = null

    override val status: TextToolbarStatus
        get() = if (mode != null) TextToolbarStatus.Shown else if (usingFallback) fallback.status else TextToolbarStatus.Hidden

    override fun showMenu(rect: Rect, onCopyRequested: (() -> Unit)?, onPasteRequested: (() -> Unit)?,
                          onCutRequested: (() -> Unit)?, onSelectAllRequested: (() -> Unit)?) {
        anchor = rect
        copy = onCopyRequested; paste = onPasteRequested; cut = onCutRequested; selectAll = onSelectAllRequested
        if (mode != null) {
            mode?.invalidate()
            mode?.invalidateContentRect()
            return
        }
        mode = if (view.isAttachedToWindow) view.startActionMode(callback, ActionMode.TYPE_FLOATING) else null
        if (mode == null) {
            usingFallback = true
            fallback.showMenu(rect, onCopyRequested, onPasteRequested, onCutRequested, onSelectAllRequested)
            Log.w("LobsterRenderer", "Composer edit menu fell back to platform toolbar")
        } else {
            if (usingFallback) fallback.hide()
            usingFallback = false
            Log.d("LobsterRenderer", "Composer edit menu shown paste=${paste != null}")
        }
    }

    override fun hide() {
        val current = mode
        mode = null
        current?.finish()
        if (usingFallback) fallback.hide()
        usingFallback = false
        clearClipboardCallbacks()
    }

    fun dispose() {
        hide()
        onSelect = null
        onNewline = null
    }

    private fun clearClipboardCallbacks() {
        copy = null; paste = null; cut = null; selectAll = null
    }

    private val callback = object : ActionMode.Callback2() {
        override fun onCreateActionMode(mode: ActionMode, menu: Menu): Boolean { populate(menu); return true }
        override fun onPrepareActionMode(mode: ActionMode, menu: Menu): Boolean { populate(menu); return true }
        override fun onGetContentRect(mode: ActionMode, view: View, outRect: android.graphics.Rect) {
            outRect.set(anchor.left.toInt(), anchor.top.toInt(), anchor.right.toInt(), anchor.bottom.toInt())
        }
        override fun onActionItemClicked(mode: ActionMode, item: MenuItem): Boolean {
            val action = when (item.itemId) {
                SELECT -> onSelect
                SELECT_ALL -> selectAll
                PASTE -> paste
                NEWLINE -> onNewline
                COPY -> copy
                CUT -> cut
                else -> return false
            }
            mode.finish()
            action?.invoke()
            return true
        }
        override fun onDestroyActionMode(mode: ActionMode) {
            this@ComposerTextToolbar.mode = null
            clearClipboardCallbacks()
        }
    }

    private fun populate(menu: Menu) {
        menu.clear()
        fun add(id: Int, order: Int, title: String, available: Boolean) {
            menu.add(0, id, order, title).setEnabled(available).setShowAsAction(MenuItem.SHOW_AS_ACTION_IF_ROOM)
        }
        // Compose supplies Copy/Cut callbacks when text is selected. Keep these
        // ahead of custom actions so they remain visible in the floating toolbar.
        if (copy != null || cut != null) {
            if (copy != null) add(COPY, 0, view.context.getString(android.R.string.copy), true)
            if (cut != null) add(CUT, 1, view.context.getString(android.R.string.cut), true)
            if (paste != null) add(PASTE, 2, view.context.getString(android.R.string.paste), true)
            add(SELECT_ALL, 3, L10n.source("全选"), selectAll != null)
        } else {
            add(SELECT, 0, L10n.source("选择"), onSelect != null)
            add(SELECT_ALL, 1, L10n.source("全选"), selectAll != null)
            if (paste != null) add(PASTE, 2, view.context.getString(android.R.string.paste), true)
        }
        add(NEWLINE, 4, L10n.source("换行"), onNewline != null)
    }

    private companion object {
        const val SELECT = 1
        const val SELECT_ALL = 2
        const val PASTE = 3
        const val NEWLINE = 4
        const val COPY = 5
        const val CUT = 6
    }
}
