package org.number.aml.core

object EmergencyNumbers {
    fun normalize(raw: String): String = raw.filter { it.isDigit() }

    fun matches(dialled: String, configured: Collection<String>): Boolean {
        val digits = normalize(dialled)
        if (digits.isEmpty()) return false
        return configured.any { candidate ->
            val expected = normalize(candidate)
            digits == expected || digits.endsWith(expected)
        }
    }
}
