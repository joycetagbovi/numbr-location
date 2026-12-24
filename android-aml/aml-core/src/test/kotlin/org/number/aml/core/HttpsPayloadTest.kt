package org.number.aml.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

class HttpsPayloadTest {
    private val identity = AmlIdentity(
        imsi = "262011234567890",
        imei = "356708041746734",
        msisdn = "+4915112345678",
        homeMcc = "262",
        homeMnc = "01",
        networkMcc = "262",
        networkMnc = "01",
        deviceModel = "AOSP Test Device",
    )

    private val fix = AmlLocationFix(
        latitude = 52.520008,
        longitude = 13.404954,
        accuracyMeters = 18.4,
        altitudeMeters = 34.2,
        confidence = 0.68,
        method = PositioningMethod.WIFI,
        timeUtcMillis = 1_798_000_000_000,
    )

    private fun payload() = HttpsAmlPayload.from(
        location = fix,
        identity = identity,
        emergencyNumber = "112",
        callStartUtcMillis = 1_797_999_990_000,
    )

    @Test
    fun formBodyUsesAnnexBKeysAndRoundTrips() {
        val encoded = HttpsFormCodec.encode(payload())
        assertTrue(encoded.contains("v=1"))
        assertTrue(encoded.contains("location_source=wifi"))
        assertTrue(encoded.contains("device_imsi=262011234567890"))
        assertTrue(encoded.contains("emergency_number=112"))
        val decoded = HttpsFormCodec.decode(encoded)
        assertEquals(52.520008, decoded.locationLatitude, 1e-6)
        assertEquals("wifi", decoded.locationSource)
        assertEquals("262", decoded.cellNetworkMcc)
        assertEquals("+4915112345678", decoded.deviceNumber)
    }

    @Test
    fun jsonBodyUsesSameAnnexBKeysAndRoundTrips() {
        val encoded = HttpsJsonCodec.encode(payload())
        assertTrue(encoded.contains("\"location_latitude\""))
        assertTrue(encoded.contains("\"location_confidence\""))
        assertTrue(encoded.contains("\"cell_network_mnc\""))
        val decoded = HttpsJsonCodec.decode(encoded)
        assertEquals(payload().deviceImei, decoded.deviceImei)
        assertEquals(0.68, decoded.locationConfidence, 1e-9)
        assertEquals("112", decoded.emergencyNumber)
    }

    @Test
    fun nullLocationUsesZeroCoordinatesAndUnknownSource() {
        val payload = HttpsAmlPayload.from(
            location = AmlLocationFix.unavailable(1_798_000_000_000),
            identity = identity,
            emergencyNumber = "112",
            callStartUtcMillis = 1_798_000_000_000,
        )
        assertEquals(0.0, payload.locationLatitude)
        assertEquals(0.0, payload.locationLongitude)
        assertEquals(0.0, payload.locationAccuracy)
        assertEquals(0.0, payload.locationConfidence)
        assertEquals("unknown", payload.locationSource)
        HttpsPayloadValidator.validate(payload)
    }

    @Test
    fun rejectsConfidenceOutsideUnitInterval() {
        val bad = payload().copy(locationConfidence = 68.0)
        assertFailsWith<AmlFormatException> { HttpsPayloadValidator.validate(bad) }
    }

    @Test
    fun unknownFieldsArePreservedAndDoNotFailValidation() {
        val decoded = HttpsJsonCodec.decode(
            HttpsJsonCodec.encode(payload()).dropLast(1) + ",\"thunderbird_version\":\"2800\"}",
        )
        assertEquals("2800", decoded.extras["thunderbird_version"])
    }
}
