package org.number.aml.core

/**
 * National-endpoint fallback decisions shared by the JVM tests and the Android
 * transmitter. South Africa may carry temporary fallback recipients until
 * official national AML endpoints are available. Environment variables override
 * those defaults.
 */
object FallbackRouting {
    fun nationalEndpointResponsive(profile: ResolvedCountryProfile): Boolean =
        profile.profile.endpoints.nationalEndpointResponsive

    fun immediateFallback(profile: ResolvedCountryProfile): Boolean =
        !nationalEndpointResponsive(profile) && profile.profile.endpoints.fallbackTransports.isNotEmpty()

    fun attemptPrimaryHttps(profile: ResolvedCountryProfile): Boolean {
        if (!nationalEndpointResponsive(profile)) return false
        if ("https" !in profile.transports) return false
        val url = profile.profile.endpoints.httpsUrl
        if (url.isNullOrBlank()) return false
        // Placeholder hosts are not live PSAP receivers. A configured production
        // or loopback test URL is attempted, and a failure can trigger fallback.
        return profile.profile.endpoints.kind != "placeholder"
    }

    fun attemptPrimarySms(profile: ResolvedCountryProfile): Boolean =
        nationalEndpointResponsive(profile) && "sms" in profile.transports

    fun fallbackAfterPrimaryFailure(profile: ResolvedCountryProfile, primaryHttpsOk: Boolean): Boolean =
        nationalEndpointResponsive(profile) &&
            !primaryHttpsOk &&
            profile.profile.endpoints.fallbackTransports.isNotEmpty()

    fun fallbackSmsDestination(
        profile: ResolvedCountryProfile,
        env: (String) -> String? = { name -> System.getenv(name) },
    ): String? {
        val endpoints = profile.profile.endpoints
        val candidates = buildList {
            endpoints.fallbackSmsEnv?.let { add(env(it)) }
            if (profile.profile.id == "za") {
                add(env("AML_EMERGENCY_SMS_TO"))
                add(endpoints.fallbackSmsRecipient)
            } else {
                add(env("AML_FALLBACK_SMS_TO"))
                add(env("AML_EMERGENCY_SMS_TO"))
                add(endpoints.fallbackSmsRecipient)
            }
        }
        val raw = candidates.firstOrNull { !it.isNullOrBlank() }?.trim() ?: return null
        return normalizeSmsDestination(raw)
    }

    fun fallbackEmailDestination(
        profile: ResolvedCountryProfile,
        env: (String) -> String? = { name -> System.getenv(name) },
    ): String? {
        val endpoints = profile.profile.endpoints
        val candidates = buildList {
            endpoints.fallbackEmailEnv?.let { add(env(it)) }
            if (profile.profile.id == "za") {
                add(env("AML_EMERGENCY_EMAIL_TO"))
                add(endpoints.fallbackEmailRecipient)
            } else {
                add(env("AML_FALLBACK_EMAIL_TO"))
                add(env("AML_EMERGENCY_EMAIL_TO"))
                add(endpoints.fallbackEmailRecipient)
            }
        }
        return candidates.firstOrNull { !it.isNullOrBlank() }?.trim()
    }

    fun normalizeSmsDestination(raw: String): String {
        val digits = raw.filter { it.isDigit() }
        return if (digits == "0834337276" || digits == "27834337276") "+27834337276" else raw.trim()
    }
}
