package org.number.aml.core

/**
 * Encodes ETSI TS 103 625 Annex A SMS payloads.
 *
 * Field order follows Table A.1. `ml` is the length of the entire message,
 * including the header and the `ml` attribute itself.
 */
object SmsPayloadEncoder {
    const val NORMATIVE_HEADER = "A\"ML"
    const val ALIAS_HEADER = "AML"

    fun encode(
        location: AmlLocationFix,
        identity: AmlIdentity,
        version: Int = 1,
        partialImsi: Boolean = true,
        includeAltitude: Boolean = false,
        timeOfCommunicationUtcMillis: Long? = null,
        headerName: String = NORMATIVE_HEADER,
    ): String {
        require(version in 1..999) { "AML version must be 1..999" }
        require(headerName == NORMATIVE_HEADER || headerName == ALIAS_HEADER) {
            "SMS header must be A\"ML or AML"
        }

        val located = location.hasCoordinates
        val fields = linkedMapOf<String, String>()
        fields[headerName] = version.toString()
        fields["lt"] = if (located) CoordinateFormat.latitude(location.latitude!!) else CoordinateFormat.UNKNOWN_LATITUDE
        fields["lg"] = if (located) CoordinateFormat.longitude(location.longitude!!) else CoordinateFormat.UNKNOWN_LONGITUDE
        fields["rd"] = CoordinateFormat.smsRadius(location.accuracyMeters, located)
        fields["top"] = CoordinateFormat.timeOfPositioning(location.timeUtcMillis)
        fields["lc"] = CoordinateFormat.smsConfidence(location.confidence, located)
        fields["pm"] = (if (located) location.method else PositioningMethod.NONE).smsCode.toString()
        fields["si"] = if (partialImsi) {
            PartialIdentifiers.partialImsi(identity.imsi, identity.homeMcc, identity.homeMnc)
        } else {
            PartialIdentifiers.httpsImsi(identity.imsi)
        }
        fields["ei"] = PartialIdentifiers.smsImei(identity.imei)
        fields["mcc"] = identity.networkMcc
        fields["mnc"] = identity.networkMnc
        if (includeAltitude) {
            val altitude = if (located) location.altitudeMeters ?: 0.0 else 0.0
            fields["al"] = CoordinateFormat.decimal(altitude, 1)
        }
        if (timeOfCommunicationUtcMillis != null) {
            fields["toc"] = CoordinateFormat.timeOfPositioning(timeOfCommunicationUtcMillis)
        }

        val withoutLength = fields.entries.joinToString(";") { "${it.key}=${it.value}" }
        return appendMessageLength(withoutLength)
    }

    /**
     * `ml` counts every character of the finished SMS, including `;ml=` and the
     * decimal digits of the length. The digit count can change the total, so the
     * length is resolved iteratively.
     */
    fun appendMessageLength(withoutLength: String): String {
        var digits = 1
        while (true) {
            val total = withoutLength.length + ";ml=".length + digits
            val needed = total.toString().length
            if (needed == digits) {
                return "$withoutLength;ml=$total"
            }
            digits = needed
        }
    }

    fun messageLengthOf(message: String): Int = message.length
}
