package org.number.aml.core

/**
 * Parsed or constructed ETSI TS 103 625 Annex A SMS payload.
 *
 * The normative header is `A"ML=<version>`. Parsers also accept the informal
 * alias `AML=<version>`.
 */
data class SmsAmlMessage(
    val version: Int,
    val latitude: String,
    val longitude: String,
    val radius: String,
    val timeOfPositioning: String,
    val confidence: String,
    val positioningMethod: Char,
    val imsi: String,
    val imei: String,
    val mcc: String,
    val mnc: String,
    val messageLength: Int,
    val altitude: String? = null,
    val timeOfCommunication: String? = null,
    val extras: Map<String, String> = emptyMap(),
    val headerName: String = SmsPayloadEncoder.NORMATIVE_HEADER,
) {
    val located: Boolean
        get() = positioningMethod != 'N' && radius != "N"
}
