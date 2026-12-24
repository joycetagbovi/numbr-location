package org.number.aml.core

/**
 * Handset and network identifiers for one emergency communication.
 *
 * IMSI and IMEI stay in memory for the AML window only.
 */
data class AmlIdentity(
    val imsi: String?,
    val imei: String?,
    val msisdn: String? = null,
    val homeMcc: String?,
    val homeMnc: String?,
    val networkMcc: String,
    val networkMnc: String,
    val deviceModel: String? = null,
) {
    init {
        require(networkMcc.matches(MCC)) { "network MCC must be 3 digits" }
        require(networkMnc.matches(MNC)) { "network MNC must be 2 or 3 digits" }
        homeMcc?.let { require(it.matches(MCC)) { "home MCC must be 3 digits" } }
        homeMnc?.let { require(it.matches(MNC)) { "home MNC must be 2 or 3 digits" } }
    }

    val roaming: Boolean
        get() = homeMcc != null && homeMcc != networkMcc

    companion object {
        val MCC = Regex("^[0-9]{3}$")
        val MNC = Regex("^[0-9]{2,3}$")
        val IMSI = Regex("^[0-9]{14,16}$")
        val IMEI = Regex("^[0-9]{14,16}$")
    }
}
