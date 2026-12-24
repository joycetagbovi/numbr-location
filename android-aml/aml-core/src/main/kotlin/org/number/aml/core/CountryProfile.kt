package org.number.aml.core

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

@Serializable
data class AmlCountryConfig(
    val schemaVersion: String,
    val defaults: ProtocolDefaults,
    val profiles: List<CountryProfile>,
)

@Serializable
data class ProtocolDefaults(
    val amlVersion: Int = 1,
    val smsHeader: String = "A\"ML",
    val httpsBodyFormat: String = "form",
    val locationConfidence: Double = 0.68,
    val sendOffsetsSeconds: List<Int> = listOf(0, 15, 30),
    val maxWindowSeconds: Int = 45,
    val t1TimeoutSeconds: Int = 20,
    val httpsTimeoutMs: Int = 8000,
    val httpsMaxRetries: Int = 2,
)

@Serializable
data class CountryProfile(
    val id: String,
    val countryIso: String,
    val name: String,
    val mcc: List<String> = emptyList(),
    val emergencyNumbers: List<String>,
    val protocol: ProfileProtocol = ProfileProtocol(),
    val endpoints: ProfileEndpoints,
)

@Serializable
data class ProfileProtocol(
    val amlVersion: Int? = null,
    val transports: List<String> = listOf("sms", "https"),
    val httpsBodyFormat: String? = null,
    val locationConfidence: Double? = null,
    val sendOffsetsSeconds: List<Int>? = null,
    val maxWindowSeconds: Int? = null,
    val t1TimeoutSeconds: Int? = null,
    val httpsTimeoutMs: Int? = null,
    val httpsMaxRetries: Int? = null,
    val smsPartialImsi: Boolean = true,
    val includeAltitude: Boolean = false,
    val includeTimeOfCommunication: Boolean = true,
)

@Serializable
data class ProfileEndpoints(
    val kind: String,
    val httpsUrl: String? = null,
    val smsDestination: String? = null,
    val smsLocalFormat: String? = null,
    val emergencyEmail: String? = null,
    val nationalEndpointResponsive: Boolean = true,
    val fallbackTransports: List<String> = emptyList(),
    val fallbackSmsEnv: String? = null,
    val fallbackEmailEnv: String? = null,
    val fallbackSmsRecipient: String? = null,
    val fallbackEmailRecipient: String? = null,
    val notes: String,
)

data class ResolvedCountryProfile(
    val profile: CountryProfile,
    val amlVersion: Int,
    val smsHeader: String,
    val httpsBodyFormat: HttpsBodyFormat,
    val locationConfidence: Double,
    val sendOffsetsSeconds: List<Int>,
    val maxWindowSeconds: Int,
    val t1TimeoutSeconds: Int,
    val httpsTimeoutMs: Int,
    val httpsMaxRetries: Int,
    val transports: List<String>,
    val smsPartialImsi: Boolean,
    val includeAltitude: Boolean,
    val includeTimeOfCommunication: Boolean,
)

object CountryProfileRegistry {
    private val json = Json { ignoreUnknownKeys = true }

    fun parse(text: String): AmlCountryConfig = json.decodeFromString(AmlCountryConfig.serializer(), text)

    fun resolve(config: AmlCountryConfig, profile: CountryProfile): ResolvedCountryProfile {
        val defaults = config.defaults
        val protocol = profile.protocol
        val format = (protocol.httpsBodyFormat ?: defaults.httpsBodyFormat).lowercase()
        return ResolvedCountryProfile(
            profile = profile,
            amlVersion = protocol.amlVersion ?: defaults.amlVersion,
            smsHeader = defaults.smsHeader,
            httpsBodyFormat = if (format == "json") HttpsBodyFormat.JSON else HttpsBodyFormat.FORM,
            locationConfidence = protocol.locationConfidence ?: defaults.locationConfidence,
            sendOffsetsSeconds = protocol.sendOffsetsSeconds ?: defaults.sendOffsetsSeconds,
            maxWindowSeconds = protocol.maxWindowSeconds ?: defaults.maxWindowSeconds,
            t1TimeoutSeconds = protocol.t1TimeoutSeconds ?: defaults.t1TimeoutSeconds,
            httpsTimeoutMs = protocol.httpsTimeoutMs ?: defaults.httpsTimeoutMs,
            httpsMaxRetries = protocol.httpsMaxRetries ?: defaults.httpsMaxRetries,
            transports = protocol.transports,
            smsPartialImsi = protocol.smsPartialImsi,
            includeAltitude = protocol.includeAltitude,
            includeTimeOfCommunication = protocol.includeTimeOfCommunication,
        )
    }

    /**
     * Select a profile from the visited network MCC when roaming, otherwise the
     * home MCC. The dialled emergency number must be listed on the profile.
     * Falls back to the generic EU 112 template when the number is 112 and no
     * MCC match exists.
     */
    fun select(
        config: AmlCountryConfig,
        visitedMcc: String?,
        homeMcc: String?,
        emergencyNumber: String,
    ): ResolvedCountryProfile? {
        val number = emergencyNumber.filter { it.isDigit() }
        val mccCandidates = listOfNotNull(visitedMcc, homeMcc).distinct()
        for (mcc in mccCandidates) {
            val match = config.profiles.firstOrNull { profile ->
                profile.id != TEST_PROFILE_ID && mcc in profile.mcc && number in profile.emergencyNumbers
            }
            if (match != null) return resolve(config, match)
        }
        val eu = config.profiles.firstOrNull { it.id == "eu-112" && number in it.emergencyNumbers }
        return eu?.let { resolve(config, it) }
    }

    /**
     * Explicit lab selection. Dialing 112 never selects this profile.
     */
    fun selectById(config: AmlCountryConfig, id: String): ResolvedCountryProfile? {
        val profile = config.profiles.firstOrNull { it.id == id } ?: return null
        return resolve(config, profile)
    }

    const val TEST_PROFILE_ID = "test"
    const val TEST_EMERGENCY_EMAIL = "kebba@number.web.za"
    const val TEST_SMS_E164 = "+27834337276"
    const val TEST_SMS_LOCAL = "0834337276"
}
