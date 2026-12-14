plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

val ciRunNumber = System.getenv("GITHUB_RUN_NUMBER")?.toIntOrNull() ?: 0
val releaseKeystorePath = System.getenv("GOODROAD_KEYSTORE_FILE")?.takeIf { it.isNotBlank() }
val releaseKeystorePass = System.getenv("GOODROAD_KEYSTORE_PASS")?.takeIf { it.isNotBlank() }
val hasReleaseKeystore =
    releaseKeystorePath != null && releaseKeystorePass != null && file(releaseKeystorePath).exists()

android {
    namespace = "pl.ekoinfo.goodroad"
    compileSdk = 35

    defaultConfig {
        applicationId = "pl.ekoinfo.goodroad"
        minSdk = 26
        targetSdk = 35
        versionCode = 143 + ciRunNumber
        versionName = "1.4.3"
    }

    signingConfigs {
        if (hasReleaseKeystore) {
            create("release") {
                storeFile = file(releaseKeystorePath!!)
                storePassword = releaseKeystorePass
                storeType = "PKCS12"
                keyAlias = "goodroad"
                keyPassword = releaseKeystorePass
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = if (hasReleaseKeystore) {
                signingConfigs.getByName("release")
            } else {
                signingConfigs.getByName("debug")
            }
        }
        debug {
            isMinifyEnabled = false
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
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.appcompat:appcompat:1.7.0")
}
