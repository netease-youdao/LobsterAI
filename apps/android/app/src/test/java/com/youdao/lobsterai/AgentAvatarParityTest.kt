package com.youdao.lobsterai

import org.junit.Assert.*
import org.junit.Test

class AgentAvatarParityTest {
    @Test fun allThirtyIconsMatchIOSInBothFormatsAndAppearances() {
        val expected = mapOf(
            "artboard" to AgentAvatarPalette(0xFFF79CF7, 0xFF8C1D8C),
            "books" to AgentAvatarPalette(0xFF9C9CF7, 0xFF1D1D8C),
            "brain" to AgentAvatarPalette(0xFFC99CF7, 0xFF541D8C),
            "briefcase" to AgentAvatarPalette(0xFF9CBAF7, 0xFF1D428C),
            "code" to AgentAvatarPalette(0xFF9CB9F7, 0xFF1D408C),
            "creation" to AgentAvatarPalette(0xFFF79CC9, 0xFF8C1D54),
            "data" to AgentAvatarPalette(0xFF9CD6F7, 0xFF1D648C),
            "diagnosis" to AgentAvatarPalette(0xFF9CF7DE, 0xFF187359),
            "document" to AgentAvatarPalette(0xFF9CC0F7, 0xFF1D498C),
            "entertainment" to AgentAvatarPalette(0xFFD39CF7, 0xFF601D8C),
            "experiment" to AgentAvatarPalette(0xFF9CF7A9, 0xFF187525),
            "fitness" to AgentAvatarPalette(0xFFF7BF9C, 0xFF8C481D),
            "folder" to AgentAvatarPalette(0xFFF7DE9C, 0xFF7D621A),
            "graduation-cap" to AgentAvatarPalette(0xFF9CAFF7, 0xFF1D348C),
            "headphones" to AgentAvatarPalette(0xFFB59CF7, 0xFF3B1D8C),
            "heart" to AgentAvatarPalette(0xFFF79CAB, 0xFF8C1D2F),
            "inspiration" to AgentAvatarPalette(0xFFF7E49C, 0xFF796519),
            "lightning" to AgentAvatarPalette(0xFFF7D69C, 0xFF865F1C),
            "lobster" to AgentAvatarPalette(0xFFF7B29C, 0xFF8C371D),
            "meditation" to AgentAvatarPalette(0xFFBA9CF7, 0xFF421D8C),
            "music" to AgentAvatarPalette(0xFFD79CF7, 0xFF641D8C),
            "pet" to AgentAvatarPalette(0xFFF7CC9C, 0xFF8C571D),
            "potted-plant" to AgentAvatarPalette(0xFFCEF79C, 0xFF487117),
            "repair" to AgentAvatarPalette(0xFF9CDEF7, 0xFF1D6D8C),
            "scales" to AgentAvatarPalette(0xFFF7E09C, 0xFF7B6219),
            "shopping-cart" to AgentAvatarPalette(0xFFF7B89C, 0xFF8C3F1D),
            "tag" to AgentAvatarPalette(0xFFF7D69C, 0xFF865F1C),
            "translation" to AgentAvatarPalette(0xFF9CF7E9, 0xFF187365),
            "translation-alt" to AgentAvatarPalette(0xFF9CF1F7, 0xFF197177),
            "travel" to AgentAvatarPalette(0xFF9CCDF7, 0xFF1D588C),
        )
        assertEquals(30, expected.size)
        assertEquals(expected.keys, AgentAvatarResources.icons.keys)
        assertEquals(expected, AgentAvatarPalettes.colors)
        expected.forEach { (name, palette) ->
            listOf("agent-avatar-svg:$name", "agent-avatar-svg_$name").forEach { icon ->
                assertEquals(name, AgentAvatarResources.name(icon))
                assertEquals(AgentAvatarResources.icons[name], AgentAvatarResources.resource(icon))
                assertEquals(palette, AgentAvatarPalettes.resolve(icon))
            }
        }
    }
    @Test fun unknownAndMalformedIdentifiersRemainSafe() {
        listOf(null, "", " \n\t", "code", "agent-avatar-svg_", "agent-avatar-svg:", "agent-avatar-svg:unknown",
            "agent-avatar-svg_code:extra", "agent-avatar-svg__code", "https://example.com/a.svg").forEach {
            assertEquals(R.drawable.agent_avatar_lobster, AgentAvatarResources.resource(it))
            assertEquals(AgentAvatarPalette(0xFFF7B29C, 0xFF8C371D), AgentAvatarPalettes.resolve(it))
        }
        assertEquals("translation-alt", AgentAvatarResources.name(" agent-avatar-svg_translation-alt "))
    }
    @Test fun mainLobsterUsesBrandSilhouetteAndRetainsCustomGlyphs() {
        listOf(null, "agent-avatar-svg:unknown", "agent-avatar-svg_lobster", "agent-avatar-svg:lobster").forEach {
            assertEquals(R.drawable.agent_main_lobster, AgentAvatarResources.resource(it, mainAgent = true))
            assertEquals(R.drawable.agent_avatar_lobster, AgentAvatarResources.resource(it, mainAgent = false))
        }
        assertEquals(R.drawable.agent_avatar_code, AgentAvatarResources.resource("agent-avatar-svg:code", mainAgent = true))
        assertEquals(LobsterIconName.ActivityThinking, RemoteActivityLayout.Kind.Thinking.icon)
    }

    @Test fun emojiKeepTheirNeutralPalette() {
        listOf("📋", "🤖", "👩🏽‍💻", "🇨🇳", "1️⃣", "❤️").forEach { emoji ->
            listOf(emoji, " $emoji ").forEach { icon ->
                assertEquals(emoji, AgentAvatarEmoji.resolve(icon))
                assertEquals(AgentAvatarPalette(0xFFE9E7F0, 0xFF393644), AgentAvatarPalettes.resolve(icon))
            }
        }
    }
    @Test fun mainIdentityOverridesIconPaletteInBothAppearances() {
        listOf(null, "", "agent-avatar-svg:unknown", "🤖", "agent-avatar-svg_lobster", "agent-avatar-svg:code").forEach {
            assertEquals(AgentAvatarPalette(0xFFFF785A, 0xFFDF3F20), AgentAvatarPalettes.resolve(it, true))
        }
        assertNotEquals(AgentAvatarPalettes.main, AgentAvatarPalettes.resolve("agent-avatar-svg_lobster"))
    }
}
