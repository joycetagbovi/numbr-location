package org.number.aml.core

import java.nio.file.Files
import java.nio.file.Path
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

class SchedulerAndProfileTest {
    @Test
    fun schedulerFiresConfiguredOffsetsThenCompletes() {
        val executor = Executors.newSingleThreadScheduledExecutor()
        val scheduler = TransmissionScheduler(
            policy = TransmissionPolicy(sendOffsetsSeconds = listOf(0, 1, 2), maxWindowSeconds = 3),
            executor = executor,
            ownsExecutor = false,
            timeUnit = TimeUnit.MILLISECONDS,
        )
        val sends = CopyOnWriteArrayList<Int>()
        val done = CountDownLatch(1)
        scheduler.start(
            onSend = { _, offset -> sends += offset },
            onFinished = { done.countDown() },
        )
        assertTrue(done.await(2, TimeUnit.SECONDS))
        assertEquals(listOf(0, 1, 2), sends.toList())
        assertEquals(AmlSessionState.COMPLETED, scheduler.state)
        executor.shutdownNow()
    }

    @Test
    fun cancelStopsPendingSendsImmediately() {
        val executor = Executors.newSingleThreadScheduledExecutor()
        val scheduler = TransmissionScheduler(
            policy = TransmissionPolicy(sendOffsetsSeconds = listOf(0, 50, 80), maxWindowSeconds = 100),
            executor = executor,
            ownsExecutor = false,
            timeUnit = TimeUnit.MILLISECONDS,
        )
        val sends = CopyOnWriteArrayList<Int>()
        val cancelled = CountDownLatch(1)
        scheduler.start(
            onSend = { _, offset -> sends += offset },
            onFinished = { },
        )
        Thread.sleep(15)
        scheduler.cancel { cancelled.countDown() }
        assertTrue(cancelled.await(1, TimeUnit.SECONDS))
        Thread.sleep(120)
        assertEquals(listOf(0), sends.toList())
        assertEquals(AmlSessionState.CANCELLED, scheduler.state)
        executor.shutdownNow()
    }

    @Test
    fun selectsGermanySouthAfricaAndRoamingProfiles() {
        val config = CountryProfileRegistry.parse(Files.readString(configPath()))
        val germany = CountryProfileRegistry.select(config, visitedMcc = "262", homeMcc = "262", emergencyNumber = "112")
        assertNotNull(germany)
        assertEquals("de", germany.profile.id)
        assertEquals(listOf(0, 15, 30), germany.sendOffsetsSeconds)

        val southAfrica = CountryProfileRegistry.select(config, visitedMcc = "655", homeMcc = "655", emergencyNumber = "10111")
        assertNotNull(southAfrica)
        assertEquals("za", southAfrica.profile.id)

        val roaming = CountryProfileRegistry.select(config, visitedMcc = "262", homeMcc = "655", emergencyNumber = "112")
        assertNotNull(roaming)
        assertEquals("de", roaming.profile.id)

        val euFallback = CountryProfileRegistry.select(config, visitedMcc = "208", homeMcc = "208", emergencyNumber = "112")
        assertNotNull(euFallback)
        assertEquals("eu-112", euFallback.profile.id)

        val testMcc = CountryProfileRegistry.select(config, visitedMcc = "999", homeMcc = "999", emergencyNumber = "112")
        assertNotNull(testMcc)
        assertEquals("eu-112", testMcc.profile.id)
    }

    @Test
    fun explicitTestProfileCarriesLabEmailAndSmsEndpoints() {
        val config = CountryProfileRegistry.parse(Files.readString(configPath()))
        val testProfile = CountryProfileRegistry.selectById(config, CountryProfileRegistry.TEST_PROFILE_ID)
        assertNotNull(testProfile)
        assertEquals("test", testProfile.profile.id)
        assertEquals(CountryProfileRegistry.TEST_EMERGENCY_EMAIL, testProfile.profile.endpoints.emergencyEmail)
        assertEquals(CountryProfileRegistry.TEST_SMS_E164, testProfile.profile.endpoints.smsDestination)
        assertEquals(CountryProfileRegistry.TEST_SMS_LOCAL, testProfile.profile.endpoints.smsLocalFormat)
        assertTrue(testProfile.profile.endpoints.notes.contains("TEST ONLY"))

        val germany = CountryProfileRegistry.select(config, visitedMcc = "262", homeMcc = "262", emergencyNumber = "112")
        assertNotNull(germany)
        assertEquals("de", germany.profile.id)
        assertEquals("112", germany.profile.endpoints.smsDestination)

        val southAfrica = CountryProfileRegistry.select(config, visitedMcc = "655", homeMcc = "655", emergencyNumber = "112")
        assertNotNull(southAfrica)
        assertEquals("za", southAfrica.profile.id)
        assertEquals("112", southAfrica.profile.endpoints.smsDestination)
    }

    @Test
    fun emergencyNumberMatchingStripsFormatting() {
        assertTrue(EmergencyNumbers.matches("+49 112", listOf("112")))
        assertTrue(EmergencyNumbers.matches("10111", listOf("112", "10111")))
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
