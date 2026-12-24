package org.number.aml.core

import java.math.BigDecimal
import java.math.RoundingMode
import java.time.Instant
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.util.Locale

object CoordinateFormat {
    private val TOP_FORMAT: DateTimeFormatter =
        DateTimeFormatter.ofPattern("yyyyMMddHHmmss").withZone(ZoneOffset.UTC)

    const val UNKNOWN_LATITUDE = "+00.00000"
    const val UNKNOWN_LONGITUDE = "+000.00000"

    fun latitude(value: Double): String {
        if (value !in -90.0..90.0) {
            throw AmlFormatException("Latitude $value is outside ±90")
        }
        return formatSigned(value, integerDigitsMin = 2)
    }

    fun longitude(value: Double): String {
        if (value !in -180.0..180.0) {
            throw AmlFormatException("Longitude $value is outside ±180")
        }
        return formatSigned(value, integerDigitsMin = 1)
    }

    fun parseLatitude(raw: String): Double = parseCoordinate(raw, 90.0, "latitude")

    fun parseLongitude(raw: String): Double = parseCoordinate(raw, 180.0, "longitude")

    fun timeOfPositioning(utcMillis: Long): String = TOP_FORMAT.format(Instant.ofEpochMilli(utcMillis))

    fun parseTimeOfPositioning(raw: String): Long {
        if (!raw.matches(Regex("^[0-9]{14}$"))) {
            throw AmlFormatException("Time of positioning must be yyyyMMddHHmmss, got '$raw'")
        }
        val formatter = DateTimeFormatter.ofPattern("yyyyMMddHHmmss").withZone(ZoneOffset.UTC)
        return try {
            Instant.from(formatter.parse(raw)).toEpochMilli()
        } catch (ex: Exception) {
            throw AmlFormatException("Invalid UTC timestamp '$raw'")
        }
    }

    /**
     * SMS radius is an integer metre count, or `N` when location failed.
     * Values are capped at five digits per Annex A.
     */
    fun smsRadius(accuracyMeters: Double?, located: Boolean): String {
        if (!located || accuracyMeters == null) return "N"
        val metres = accuracyMeters.coerceAtLeast(0.0).toInt().coerceAtMost(99_999)
        return metres.toString()
    }

    fun smsConfidence(confidence: Double, located: Boolean): String {
        if (!located) return "0"
        val percent = (confidence * 100.0).toInt().coerceIn(1, 99)
        return percent.toString()
    }

    private fun formatSigned(value: Double, integerDigitsMin: Int): String {
        val sign = if (value < 0.0) "-" else "+"
        val scaled = BigDecimal.valueOf(value).abs().setScale(5, RoundingMode.HALF_UP)
        val plain = scaled.toPlainString()
        val parts = plain.split('.')
        val integer = parts[0].padStart(integerDigitsMin, '0')
        val fraction = (parts.getOrElse(1) { "0" }).padEnd(5, '0').take(5)
        return "$sign$integer.$fraction"
    }

    private fun parseCoordinate(raw: String, maxAbs: Double, label: String): Double {
        val trimmed = raw.trim()
        if (!trimmed.matches(Regex("^[+-]?[0-9]{1,3}\\.[0-9]{1,8}$")) &&
            !trimmed.matches(Regex("^[+-]?[0-9]{1,3}$"))
        ) {
            throw AmlFormatException("Invalid $label '$raw'")
        }
        val value = trimmed.toDouble()
        if (value < -maxAbs || value > maxAbs) {
            throw AmlFormatException("$label $value is outside ±$maxAbs")
        }
        return value
    }

    fun decimal(value: Double, scale: Int = 5): String =
        String.format(Locale.US, "%.${scale}f", value)
}
