package org.number.aml

import android.content.Context
import org.number.aml.core.AmlCountryConfig
import org.number.aml.core.CountryProfileRegistry

object CountryConfigAssets {
    fun load(context: Context): AmlCountryConfig {
        val text = context.assets.open("aml-countries.json").bufferedReader().use { it.readText() }
        return CountryProfileRegistry.parse(text)
    }
}
