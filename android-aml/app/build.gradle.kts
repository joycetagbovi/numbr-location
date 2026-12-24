plugins {
    id("com.android.application")
    kotlin("android")
}

android {
    namespace = "org.number.aml"
    compileSdk = 34

    defaultConfig {
        applicationId = "org.number.aml"
        minSdk = 34
        targetSdk = 34
        versionCode = 1
        versionName = "1.0.0"
    }

    buildFeatures {
        buildConfig = true
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            buildConfigField("boolean", "AML_ALLOW_TEST_PROFILE", "false")
        }
        debug {
            isMinifyEnabled = false
            buildConfigField("boolean", "AML_ALLOW_TEST_PROFILE", "true")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }
}

dependencies {
    implementation(project(":aml-core"))
}

tasks.register<Copy>("syncAmlCountryConfig") {
    from(rootProject.file("../config/aml-countries.json"))
    into("src/main/assets")
}

tasks.named("preBuild") {
    dependsOn("syncAmlCountryConfig")
}
