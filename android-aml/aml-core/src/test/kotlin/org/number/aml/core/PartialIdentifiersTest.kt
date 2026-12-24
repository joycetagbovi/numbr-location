package org.number.aml.core

import kotlin.test.Test
import kotlin.test.assertEquals

class PartialIdentifiersTest {
    @Test
    fun smsImsiKeepsMccMncAndZerosTheRest() {
        assertEquals("262010000000000", PartialIdentifiers.partialImsi("262011234567890", "262", "01"))
        assertEquals("310260000000000", PartialIdentifiers.partialImsi("310260123456789", "310", "260"))
    }

    @Test
    fun httpsKeepsFullImsiAndImei() {
        assertEquals("262011234567890", PartialIdentifiers.httpsImsi("262011234567890"))
        assertEquals("356708041746734", PartialIdentifiers.httpsImei("356708041746734"))
    }
}
