import java.util.Properties

plugins { id("com.android.application"); kotlin("android") }

// The release key lives outside the repository.
val sign = Properties().apply {
    File(System.getProperty("user.home"), ".corsaircast-signing/signing.properties").takeIf { it.exists() }?.inputStream()?.use { load(it) }
}

android {
    namespace = "quest.bootybay.corsaircast"
    compileSdk = 36
    defaultConfig {
        applicationId = "quest.bootybay.corsaircast"
        minSdk = 29
        targetSdk = 36
        versionCode = 1
        versionName = "0.1.0"
    }
    if (sign.getProperty("storeFile") != null) signingConfigs.create("rel") {
        storeFile = File(sign.getProperty("storeFile"))
        storePassword = sign.getProperty("password")
        keyAlias = "corsaircast"
        keyPassword = sign.getProperty("password")
    }
    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"))
            signingConfig = signingConfigs.findByName("rel")
        }
    }
    compileOptions { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }
    kotlinOptions { jvmTarget = "17" }
    dependenciesInfo { includeInApk = false; includeInBundle = false }
}

// The interface is the same one the Windows app uses. Run `npm run build` in desktop/ first.
val copyUi by tasks.registering(Sync::class) {
    from(rootProject.file("../desktop/dist"))
    into(layout.projectDirectory.dir("src/main/assets/www"))
}
tasks.named("preBuild") { dependsOn(copyUi) }

dependencies {
    implementation("androidx.activity:activity:1.10.1")
    implementation("androidx.media3:media3-exoplayer:1.8.0")
    implementation("androidx.media3:media3-exoplayer-hls:1.8.0")
    implementation("androidx.media3:media3-exoplayer-dash:1.8.0")
    implementation("androidx.media3:media3-datasource-okhttp:1.8.0")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    testImplementation("junit:junit:4.13.2")
}
