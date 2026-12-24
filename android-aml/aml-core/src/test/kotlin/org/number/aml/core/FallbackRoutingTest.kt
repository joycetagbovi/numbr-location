package org.number.aml.core

import java.nio.file.Files
import java.nio.file.Path
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class FallbackRoutingTest {
    @Test
    fun southAfricaFallsBackImmediatelyAndKeepsEmergencyTriggers() {
        val config = CountryProfileRegistry.parse(Files.readString(configPath()))
        for (number in listOf("112", "10111", "10177")) {
            val profile = CountryProfileRegistry.select(config, "655", "655", number)
            assertEquals("za", profile?.profile?.id)
        }
        val za = CountryProfileRegistry.select(config, "655", "655", "112")!!
        assertFalse(za.profile.endpoints.nationalEndpointResponsive)
        assertEquals(listOf("sms", "email"), za.profile.endpoints.fallbackTransports)
        assertEquals("AML_ZA_SMS_TO", za.profile.endpoints.fallbackSmsEnv)
        assertEquals("AML_ZA_EMAIL_TO", za.profile.endpoints.fallbackEmailEnv)
        assertEquals("+27834337276", za.profile.endpoints.fallbackSmsRecipient)
        assertEquals("kebba@number.web.za", za.profile.endpoints.fallbackEmailRecipient)
        assertTrue(za.profile.endpoints.notes.contains("TEMPORARY"))
        assertTrue(za.profile.endpoints.notes.contains("0834337276"))
        assertTrue(FallbackRouting.immediateFallback(za))
        assertFalse(FallbackRouting.attemptPrimaryHttps(za))
        assertFalse(FallbackRouting.attemptPrimarySms(za))
        assertEquals("+27834337276", FallbackRouting.fallbackSmsDestination(za) { null })
        assertEquals("kebba@number.web.za", FallbackRouting.fallbackEmailDestination(za) { null })

        val env = mapOf("AML_ZA_SMS_TO" to "0834337276", "AML_ZA_EMAIL_TO" to "za-ops@example.invalid")
        assertEquals("+27834337276", FallbackRouting.fallbackSmsDestination(za) { env[it] })
        assertEquals("za-ops@example.invalid", FallbackRouting.fallbackEmailDestination(za) { env[it] })
    }

    @Test
    fun germanyAndEuKeepPrimary112AndFallBackAfterHttpsFailure() {
        val config = CountryProfileRegistry.parse(Files.readString(configPath()))
        val germany = CountryProfileRegistry.select(config, "262", "262", "112")!!
        assertTrue(germany.profile.endpoints.nationalEndpointResponsive)
        assertEquals(listOf("sms", "email"), germany.profile.endpoints.fallbackTransports)
        assertEquals("112", germany.profile.endpoints.smsDestination)
        assertEquals(null, germany.profile.endpoints.fallbackSmsRecipient)
        assertEquals(null, germany.profile.endpoints.fallbackEmailRecipient)
        assertFalse(FallbackRouting.immediateFallback(germany))
        assertTrue(FallbackRouting.attemptPrimarySms(germany))
        assertTrue(FallbackRouting.fallbackAfterPrimaryFailure(germany, primaryHttpsOk = false))
        assertFalse(FallbackRouting.fallbackAfterPrimaryFailure(germany, primaryHttpsOk = true))

        val eu = CountryProfileRegistry.select(config, "208", "208", "112")!!
        assertEquals("eu-112", eu.profile.id)
        assertEquals(listOf("sms", "email"), eu.profile.endpoints.fallbackTransports)
        assertEquals(null, eu.profile.endpoints.fallbackSmsRecipient)
        assertEquals(null, eu.profile.endpoints.fallbackEmailRecipient)
        assertTrue(FallbackRouting.fallbackAfterPrimaryFailure(eu, primaryHttpsOk = false))
    }

    private fun configPath(): Path {
        val candidates = listOf(
            Path.of("config/aml-countries.json"),
            Path.of("../config/aml-countries.json"),
            Path.of("../../config/aml-countries.json"),
            Path.of("../../../config/aml-countries.json"),
        )
        return candidates.first { Files.exists(it) }
    }
}
