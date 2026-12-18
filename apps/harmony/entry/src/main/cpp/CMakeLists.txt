cmake_minimum_required(VERSION 3.24)
project(DesktopWebSocket LANGUAGES C CXX)
include(FetchContent)

set(CMAKE_POSITION_INDEPENDENT_CODE ON)
get_filename_component(app_root "${CMAKE_CURRENT_LIST_DIR}/../../../.." ABSOLUTE)
set(archives "${app_root}/third_party/desktop-websocket")

# Bundled libraries use __FILE__ in diagnostics. Keep checkout paths out of the HAP.
add_compile_options("-fmacro-prefix-map=${app_root}=.")

# Both source archives are checked into the project. No network access is used.
set(MBEDTLS_FATAL_WARNINGS OFF CACHE BOOL "" FORCE)
set(ENABLE_PROGRAMS OFF CACHE BOOL "" FORCE)
set(ENABLE_TESTING OFF CACHE BOOL "" FORCE)
set(MBEDTLS_USER_CONFIG_FILE "${CMAKE_CURRENT_LIST_DIR}/mbedtls_threading.h" CACHE FILEPATH "" FORCE)
FetchContent_Declare(mbedtls
  URL "${archives}/mbedtls-3.6.8.tar.bz2"
  URL_HASH SHA256=bc54b818e87f49c0b3281dd85d24adaede0e63b4e822e3fbd49c005a38b9595b)
FetchContent_MakeAvailable(mbedtls)

# Build libcurl with the just-built TLS libraries, never the host's TLS installation.
set(MBEDTLS_INCLUDE_DIR "${mbedtls_SOURCE_DIR}/include")
set(MBEDTLS_LIBRARY mbedtls)
set(MBEDX509_LIBRARY mbedx509)
set(MBEDCRYPTO_LIBRARY mbedcrypto)
set(CURL_USE_MBEDTLS ON CACHE BOOL "" FORCE)
set(BUILD_STATIC_LIBS ON CACHE BOOL "" FORCE)
foreach(setting BUILD_SHARED_LIBS BUILD_CURL_EXE BUILD_EXAMPLES BUILD_TESTING
    BUILD_LIBCURL_DOCS BUILD_MISC_DOCS CURL_USE_OPENSSL CURL_USE_PKGCONFIG
    CURL_USE_LIBPSL CURL_USE_LIBSSH2 USE_LIBIDN2 USE_NGHTTP2 CURL_ZLIB CURL_BROTLI CURL_ZSTD)
  set(${setting} OFF CACHE BOOL "" FORCE)
endforeach()
foreach(protocol DICT FILE FTP GOPHER IMAP IPFS LDAP LDAPS MQTT POP3 RTSP SMTP TELNET TFTP)
  set(CURL_DISABLE_${protocol} ON CACHE BOOL "" FORCE)
endforeach()
set(CURL_DISABLE_INSTALL ON CACHE BOOL "" FORCE)
# Trust anchors are supplied by the application from the device's trust store.
set(CURL_CA_BUNDLE "none" CACHE STRING "" FORCE)
set(CURL_CA_PATH "none" CACHE STRING "" FORCE)
FetchContent_Declare(curl
  URL "${archives}/curl-8.24.0.tar.xz"
  URL_HASH SHA256=fc2186817a3966cc99567da5d7284bcd5ed0538d654a634f666ebeeeebe4b174)
FetchContent_MakeAvailable(curl)

add_library(desktop_websocket SHARED desktop_websocket.cpp)
target_compile_features(desktop_websocket PRIVATE cxx_std_17)
# Keep the embedded TLS and curl symbols local to this module.
target_link_options(desktop_websocket PRIVATE "-Wl,--exclude-libs,ALL")
target_link_libraries(desktop_websocket PRIVATE CURL::libcurl libace_napi.z.so)
