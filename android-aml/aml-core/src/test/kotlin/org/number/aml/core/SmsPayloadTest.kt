package org.number.aml.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

class SmsPayloadTest {
    private val identity = AmlIdentity(
        imsi = "262011234567890",
        imei = "356708041746734",
        homeMcc = "262",
        homeMnc = "01",
        networkMcc = "262",
        networkMnc = "01",
    )

    private val fix = AmlLocationFix(
        latitude = 52.520008,
        longitude = 13.404954,
        accuracyMeters = 18.4,
        altitudeMeters = 34.0,
        confidence = 0.68,
        method = PositioningMethod.GNSS,
        timeUtcMillis = CoordinateFormat.parseTimeOfPositioning("20261223041530"),
    )

    @Test
    fun encodesNormativeHeaderAndExactMessageLength() {
        val sms = SmsPayloadEncoder.encode(fix, identity, includeAltitude = true, timeOfCommunicationUtcMillis = fix.timeUtcMillis)
        assertTrue(sms.startsWith("A\"ML=1;"), sms)
        assertTrue(sms.contains(";lt=+52.52001;"), sms)
        assertTrue(sms.contains(";lg=+13.40495;"), sms)
        assertTrue(sms.contains(";rd=18;"), sms)
        assertTrue(sms.contains(";top=20261223041530;"), sms)
        assertTrue(sms.contains(";lc=68;"), sms)
        assertTrue(sms.contains(";pm=G;"), sms)
        assertTrue(sms.contains(";si=262010000000000;"), sms)
        assertTrue(sms.contains(";ei=356708041746734;"), sms)
        assertTrue(sms.contains(";mcc=262;mnc=01;"), sms)
        val parsed = SmsPayloadParser.parse(sms)
        assertEquals(sms.length, parsed.messageLength)
        assertEquals(sms.length, SmsPayloadEncoder.messageLengthOf(sms))
        assertTrue(sms.endsWith(";ml=${sms.length}"))
    }

    @Test
    fun encodesNullLocationPerAnnexA() {
        val sms = SmsPayloadEncoder.encode(AmlLocationFix.unavailable(fix.timeUtcMillis), identity)
        assertTrue(sms.contains(";lt=+00.00000;"))
        assertTrue(sms.contains(";lg=+000.00000;"))
        assertTrue(sms.contains(";rd=N;"))
        assertTrue(sms.contains(";lc=0;"))
        assertTrue(sms.contains(";pm=N;"))
        val parsed = SmsPayloadParser.parse(sms)
        assertEquals(false, parsed.located)
    }

    @Test
    fun parserAcceptsAnyFieldOrderAndAliasHeader() {
        val canonical = SmsPayloadEncoder.encode(fix, identity)
        val parsed = SmsPayloadParser.parse(canonical)
        val reordered = listOf(
            "ml=${canonical.length}",
            "mnc=${parsed.mnc}",
            "mcc=${parsed.mcc}",
            "ei=${parsed.imei}",
            "si=${parsed.imsi}",
            "pm=${parsed.positioningMethod}",
            "lc=${parsed.confidence}",
            "top=${parsed.timeOfPositioning}",
            "rd=${parsed.radius}",
            "lg=${parsed.longitude}",
            "lt=${parsed.latitude}",
            "AML=${parsed.version}",
        ).joinToString(";")
        // Recompute ml after switching header from A"ML to AML (one character shorter).
        val withoutMl = reordered.substringBeforeLast(";ml=")
        // The list above starts with ml, so rebuild without length then append.
        val body = reordered.split(';').filterNot { it.startsWith("ml=") }.joinToString(";")
        val rebuilt = SmsPayloadEncoder.appendMessageLength(body)
        val alias = SmsPayloadParser.parse(rebuilt)
        assertEquals(SmsPayloadEncoder.ALIAS_HEADER, alias.headerName)
        assertEquals(parsed.latitude, alias.latitude)
        assertEquals(rebuilt.length, alias.messageLength)
        assertTrue(withoutMl.isNotEmpty())
    }

    @Test
    fun parserIgnoresUnknownAttributes() {
        val sms = SmsPayloadEncoder.encode(fix, identity)
        val withExtra = SmsPayloadEncoder.appendMessageLength(
            sms.substringBeforeLast(";ml=") + ";zz=future",
        )
        val parsed = SmsPayloadParser.parse(withExtra)
        assertEquals("future", parsed.extras["zz"])
    }

    @Test
    fun rejectsWrongMessageLength() {
        val sms = SmsPayloadEncoder.encode(fix, identity)
        val broken = sms.replace(Regex("ml=[0-9]+$"), "ml=1")
        assertFailsWith<AmlFormatException> { SmsPayloadParser.parse(broken) }
    }

    @Test
    fun longitudeFitsTenCharacterLimit() {
        val west = fix.copy(longitude = -122.08461, latitude = 37.42175)
        val sms = SmsPayloadEncoder.encode(west, identity)
        val parsed = SmsPayloadParser.parse(sms)
        assertTrue(parsed.longitude.length <= 10, parsed.longitude)
        assertEquals("-122.08461", parsed.longitude)
        assertEquals("+37.42175", parsed.latitude)
    }

    @Test
    fun roamingUsesVisitedMccMnc() {
        val roaming = identity.copy(networkMcc = "655", networkMnc = "10", homeMcc = "262", homeMnc = "01")
        val sms = SmsPayloadEncoder.encode(fix, roaming)
        assertTrue(sms.contains(";mcc=655;mnc=10;"))
        assertTrue(sms.contains(";si=262010000000000;"))
    }
}
