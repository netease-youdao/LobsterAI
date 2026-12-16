// Concurrent app connections share mbed TLS's PSA crypto subsystem.
#define MBEDTLS_THREADING_C
#define MBEDTLS_THREADING_PTHREAD
