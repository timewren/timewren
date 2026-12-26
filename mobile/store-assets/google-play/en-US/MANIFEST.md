# TimeWren · Google Play · en-US

Archive from 1.0.1. The captures come from a build with the old Android package
name `com.timewren.app`; the Android app is `com.mahoje.timewren` since
3 December 2026. The public Play listing for `com.mahoje.timewren` uses these
captures: on 26 December 2026 its icon and four screenshots were byte for byte
the files below (the feature graphic was not compared). There is no newer
Android set, so they do not show app changes made after 1.0.1.

Source: `mahope/timetrack-app` at `4cd4850757f7755dae5c0f8cd836b210d53effaa`
(TimeWren 1.0.1, Android build 1, `com.timewren.app`).

The 512 px icon is a downsample of `assets/timewren/icon.png`. Its 32-bit PNG
alpha channel is fully opaque (255 at every pixel). The feature graphic uses
`assets/timewren/splash-icon.png`, Lichen and Thicket from `config/brands.ts`,
the app's Inter Semibold and Regular, and the English subtitle from
`docs/TIMEWREN-STORES.md`.

[Google Play preview asset requirements](https://support.google.com/googleplay/android-developer/answer/9866151)

## Capture environment

- Dedicated TimeWrenPlay AVD on an Apple Silicon Mac, Android 15 (API 35),
  `sdk_gphone64_arm64`, 420 dpi, 1080×1920.
- Android locale en-US, app language English, light theme. The emulator's
  System UI demo mode set a consistent status-bar clock and battery.
- Offline capture with synthetic data entered through the app in local mode.
  The login screen shows the default public TimeWren Cloud URL.

## Release build and smoke checks

`APP_VARIANT=timewren EXPO_PUBLIC_APP_ENV=production APP_BUILD_NUMBER=1`
with Expo Android prebuild and Gradle `:app:assembleRelease` for arm64-v8a.
The installed APK contains the release JavaScript bundle, is non-debuggable,
and uses the generated Android debug signing key for local installation.
APK SHA-256:
`d5dd1c1cf1a28942bea37325cfed4ccdef3133a538aad3cd93582b1567aee2ba`.

The clean Gradle build initially failed because Reanimated expected
`libworklets.so` below `intermediates/cmake`, while Gradle generated it below
`intermediates/cxx`. A symlink within the disposable build directory pointed
to that generated library. The retry assembled successfully with release
lint and R8. Firebase Android push credentials were absent for this local
build. `pnpm check:assets` passed. Targeted Jest run for local mode, server
selection and i18n passed (9 suites, 116 tests).

On-device smoke covered launch, opening the server selector on login,
entering local mode, adding five projects, saving three time entries (10 h
total), opening weekly statistics, and starting and stopping the timer.
The captures were checked visually for English UI and synthetic content.
The exported phone captures match the original ADB screencap RGB pixels
exactly, with the alpha channel removed. The server was left on its default
selection.

## Files

| File | Pixels | Format | Bytes | SHA-256 |
| --- | --- | --- | ---: | --- |
| `icon.png` | 512×512 | RGBA PNG | 24073 | `294f68ca364c595e0d80e9c9cd6d45d05d1b9596ec3ca34159ec5dd89f99b955` |
| `feature-graphic.png` | 1024×500 | RGB PNG | 35077 | `1d5a298096a5bef1c03e13d1c0e6ec7ba7005b96e6f5858ec3a4f351c7020a78` |
| `01-timer.png` | 1080×1920 | RGB PNG | 102924 | `be7d7b7a12c72e0dd2259a5deb23b64b7668fbad796104d8fab607641f44e9a2` |
| `02-week-overview.png` | 1080×1920 | RGB PNG | 90718 | `86b13b95bb3ae6e7ce7d1f4fdd69fe9305a2e533b4846859780ac2e4a1dc0b92` |
| `03-projects.png` | 1080×1920 | RGB PNG | 83794 | `5576ce806433cfcad676681e676f87edb91b7939f8ff94141581431da95b2554` |
| `04-server-login.png` | 1080×1920 | RGB PNG | 107233 | `0fb554055fa5926d9127b5b7522ed2e7e326b0c04955d2bf34cce71064fdabf8` |

Phone screenshot order:

1. Running timer for Homepage design, with the Studio website project selected.
2. Week 47 statistics, showing daily time and totals by project.
3. Projects tab with five sample projects.
4. Login screen with the TimeWren Cloud and self-hosted server options.
