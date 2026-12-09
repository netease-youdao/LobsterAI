package com.youdao.lobsterai

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class LegalDocumentUrlTest {
    @Test fun acceptsSecureHostedDocuments() {
        assertTrue(LegalDocumentUrl.isAllowed("https://c.youdao.com/dict/hardware/law/personal_information_processing.html"))
    }

    @Test fun rejectsUnsafeOrMalformedDocuments() {
        assertFalse(LegalDocumentUrl.isAllowed("http://c.youdao.com/privacy.html"))
        assertFalse(LegalDocumentUrl.isAllowed("javascript:alert(1)"))
        assertFalse(LegalDocumentUrl.isAllowed("https:///privacy.html"))
        assertFalse(LegalDocumentUrl.isAllowed("https://user@example.com/privacy.html"))
    }
}
