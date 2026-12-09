package com.youdao.lobsterai

/** Geometry for return-button visibility; bottom follow uses the actual list scroll boundary. */
internal object RemoteConversationScrollPolicy {
    fun isNearBottom(
        totalItemsCount: Int,
        lastVisibleIndex: Int?,
        lastVisibleOffset: Int,
        lastVisibleSize: Int,
        viewportEndOffset: Int,
        thresholdPx: Int,
        trailingSpacerWithSpacing: Int? = null,
        afterContentPadding: Int = 0,
    ): Boolean {
        if (lastVisibleIndex == null || totalItemsCount == 0) return true
        val remaining = when (totalItemsCount - 1 - lastVisibleIndex) {
            0 -> 0
            1 -> trailingSpacerWithSpacing ?: return false
            else -> return false
        }
        val contentEnd = lastVisibleOffset.toLong() + lastVisibleSize + remaining + afterContentPadding
        return contentEnd <= viewportEndOffset.toLong() + thresholdPx
    }

    fun showsButton(hasUserScrolled: Boolean, followingBottom: Boolean, nearBottom: Boolean): Boolean =
        hasUserScrolled && !followingBottom && !nearBottom
}
