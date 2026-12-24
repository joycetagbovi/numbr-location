package org.number.aml.core

/**
 * Privacy handling required by ETSI TS 103 625 Annex A.
 *
 * SMS `si` carries MCC/MNC only; the remaining IMSI digits are replaced with
 * zeros. HTTPS carries the full IMSI when the handset can read it.
 */
object PartialIdentifiers {
    fun partialImsi(imsi: String?, homeMcc: String?, homeMnc: String?): String {
        val prefix = when {
            !imsi.isNullOrBlank() && imsi.all { it.isDigit() } && imsi.length >= 5 -> {
                val mncLength = homeMnc?.length ?: 2
                imsi.take(3 + mncLength.coerceIn(2, 3))
            }
            !homeMcc.isNullOrBlank() && !homeMnc.isNullOrBlank() -> homeMcc + homeMnc
            else -> "00000"
        }
        val digits = prefix.filter { it.isDigit() }.ifEmpty { "00000" }
        return digits.padEnd(15, '0').take(15)
    }

    fun smsImei(imei: String?): String {
        val digits = imei?.filter { it.isDigit() }.orEmpty()
        return when {
            digits.length in 14..16 -> digits
            digits.isEmpty() -> "000000000000000"
            else -> digits.padEnd(15, '0').take(16)
        }
    }

    fun httpsImsi(imsi: String?): String {
        val digits = imsi?.filter { it.isDigit() }.orEmpty()
        return if (digits.length in 14..16) digits else digits.padEnd(15, '0').take(15).ifEmpty { "000000000000000" }
    }

    fun httpsImei(imei: String?): String = smsImei(imei)
}
