package org.number.aml.core

/**
 * ETSI TS 103 625 positioning method.
 *
 * SMS `pm` is a single uppercase character. HTTPS `location_source` uses the
 * Annex B token.
 */
enum class PositioningMethod(
    val smsCode: Char,
    val httpsSource: String,
    val pidfMethod: String,
) {
    GNSS('G', "gps", "GPS"),
    WIFI('W', "wifi", "WLAN"),
    CELL('C', "cell", "CELL"),
    NONE('N', "unknown", "Manual");

    companion object {
        fun fromSmsCode(code: Char): PositioningMethod =
            entries.firstOrNull { it.smsCode == code.uppercaseChar() }
                ?: throw AmlFormatException("Unknown positioning method '$code'")

        fun fromHttpsSource(source: String): PositioningMethod {
            val normalized = source.trim().lowercase()
            return when (normalized) {
                "gps", "gnss", "agps", "agnss" -> GNSS
                "wifi", "wi-fi", "wlan" -> WIFI
                "cell" -> CELL
                "unknown", "none", "null" -> NONE
                else -> throw AmlFormatException("Unknown location_source '$source'")
            }
        }

        /**
         * Map an Android / browser provider name onto the AML method.
         * Hybrid fixes are classified by the predominant provider, per ETSI 6.2.1.
         */
        fun fromProvider(provider: String?): PositioningMethod {
            val value = provider?.lowercase().orEmpty()
            return when {
                value.contains("gps") || value.contains("gnss") -> GNSS
                value.contains("wifi") || value.contains("wlan") -> WIFI
                value.contains("network") || value.contains("cell") -> CELL
                value.contains("fused") -> GNSS
                else -> NONE
            }
        }
    }
}
