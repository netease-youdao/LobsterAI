package com.youdao.lobsterai

import org.junit.Assert.*
import org.junit.Test

class RemoteConversationScrollPolicyTest {
    @Test fun initialLayoutAndProgrammaticChangesNeverShowButton() {
        assertFalse(RemoteConversationScrollPolicy.showsButton(false, true, true))
        assertFalse(RemoteConversationScrollPolicy.showsButton(false, false, false))
        assertFalse(RemoteConversationScrollPolicy.showsButton(true, true, false))
    }

    @Test fun userScrollAwayShowsButtonAndReturningHidesIt() {
        assertTrue(RemoteConversationScrollPolicy.showsButton(true, false, false))
        assertFalse(RemoteConversationScrollPolicy.showsButton(true, false, true))
        assertFalse(RemoteConversationScrollPolicy.showsButton(true, true, true))
    }

    @Test fun emptyAndShortListsAreAlreadyAtBottom() {
        assertTrue(RemoteConversationScrollPolicy.isNearBottom(0, null, 0, 0, 600, 80))
        assertTrue(RemoteConversationScrollPolicy.isNearBottom(1, 0, 14, 200, 600, 80))
    }

    @Test fun tallLastMessageMustReachItsBottom() {
        assertFalse(RemoteConversationScrollPolicy.isNearBottom(3, 2, 0, 900, 600, 80))
        assertTrue(RemoteConversationScrollPolicy.isNearBottom(3, 2, -220, 900, 600, 80))
        assertFalse(RemoteConversationScrollPolicy.isNearBottom(3, 2, -219, 900, 600, 80))
    }

    @Test fun earlierRowsRemainAwayEvenWhenFullyVisible() {
        assertFalse(RemoteConversationScrollPolicy.isNearBottom(10, 4, 400, 20, 600, 80))
    }

    @Test fun viewportResizeKeepsGeometryAccurate() {
        assertTrue(RemoteConversationScrollPolicy.isNearBottom(3, 2, 400, 200, 600, 80))
        assertFalse(RemoteConversationScrollPolicy.isNearBottom(3, 2, 400, 200, 350, 80))
        assertTrue(RemoteConversationScrollPolicy.isNearBottom(3, 2, 150, 200, 350, 80))
    }

    @Test fun offscreenTrailingSpacerCountsByHeightAtTheButtonThreshold() {
        // Last visible row ends 44px below the viewport. The spacer, gap and
        // bottom padding account for the other 36px of scroll distance.
        assertTrue(RemoteConversationScrollPolicy.isNearBottom(3, 1, 444, 200, 600, 80, 28, 8))
        assertFalse(RemoteConversationScrollPolicy.isNearBottom(3, 1, 445, 200, 600, 80, 28, 8))
        assertFalse(RemoteConversationScrollPolicy.isNearBottom(3, 0, 444, 200, 600, 80, 28, 8))
    }
}
