# Desktop WebSocket dependencies

The HarmonyOS NDK builds these upstream source releases statically into
`libdesktop_websocket.so`. CMake verifies the pinned SHA-256 values before
extracting either archive. Both archives contain their original license files
and third-party notices.

| Release | SHA-256 | License |
| --- | --- | --- |
| [curl 8.24.0](https://github.com/curl/curl/releases/tag/curl-8_24_0) | `fc2186817a3966cc99567da5d7284bcd5ed0538d654a634f666ebeeeebe4b174` | [curl](../../entry/src/main/resources/rawfile/desktop-websocket/curl-LICENSE.txt) |
| [Mbed TLS 3.6.8](https://github.com/Mbed-TLS/mbedtls/releases/tag/mbedtls-3.6.8) | `bc54b818e87f49c0b3281dd85d24adaede0e63b4e822e3fbd49c005a38b9595b` | [Apache-2.0 OR GPL-2.0-or-later](../../entry/src/main/resources/rawfile/desktop-websocket/mbedtls-LICENSE.txt) |
