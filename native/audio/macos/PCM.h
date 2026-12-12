#pragma once

#include <math.h>
#include <stdbool.h>
#include <stdint.h>
#include <string.h>

// The app's pipe format is signed, little-endian, interleaved stereo. ARM64 and
// Intel Macs are both little-endian. Keep the inner loop independent of Cocoa.
#if __BYTE_ORDER__ != __ORDER_LITTLE_ENDIAN__
#error "Framecue requires a little-endian target."
#endif

enum { kFramecueRate = 48000, kFramecueFrames = 1024 };

static inline int16_t sample16(const uint8_t *input, bool floating) {
    if (!floating) {
        int16_t value;
        memcpy(&value, input, sizeof value);
        return value;
    }
    float value;
    memcpy(&value, input, sizeof value);
    if (!isfinite(value)) return 0;
    if (value >= 1.0f) return INT16_MAX;
    if (value <= -1.0f) return INT16_MIN;
    return (int16_t)(value * 32768.0f);
}

static inline void interleavePCM(int16_t *output, const void *left, const void *right,
                                int count, bool floating, bool planar) {
    const size_t bytes = floating ? sizeof(float) : sizeof(int16_t);
    const uint8_t *l = left;
    const uint8_t *r = planar ? (const uint8_t *)right : l + bytes;
    const size_t stride = planar ? bytes : bytes * 2;
    for (int i = 0; i < count; ++i) {
        output[2 * i]     = sample16(l + i * stride, floating);
        output[2 * i + 1] = sample16(r + i * stride, floating);
    }
}
