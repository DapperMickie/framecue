#include "PCM.h"
// Keep checks enabled even when the toolchain defines NDEBUG for -O2.
#undef NDEBUG
#include <assert.h>
#include <stdio.h>

static void check(const int16_t *result) {
    // Includes stereo ordering, negative and positive limits, and silence.
    const int16_t expected[] = {INT16_MIN, INT16_MAX, 16384, -8192, 0, 0, -16384, 8192};
    assert(memcmp(expected, result, sizeof expected) == 0);
    const uint8_t bytes[] = {0, 128, 255, 127, 0, 64, 0, 224};
    assert(memcmp(bytes, result, sizeof bytes) == 0);
}

int main(void) {
    int16_t output[2 * kFramecueFrames];
    const float l[] = {-2, .5f, NAN, -.5f};
    const float r[] = {1, -.25f, INFINITY, .25f};
    interleavePCM(output, l, r, 4, true, true);
    check(output);

    const float stereo[] = {-1, 2, .5f, -.25f, 0, -0.f, -.5f, .25f};
    interleavePCM(output, stereo, NULL, 4, true, false);
    check(output);

    const int16_t l16[] = {INT16_MIN, 16384, 0, -16384};
    const int16_t r16[] = {INT16_MAX, -8192, 0, 8192};
    interleavePCM(output, l16, r16, 4, false, true);
    check(output);

    const int16_t stereo16[] = {INT16_MIN, INT16_MAX, 16384, -8192, 0, 0, -16384, 8192};
    interleavePCM(output, stereo16, NULL, 4, false, false);
    check(output);

    float left[kFramecueFrames], right[kFramecueFrames];
    for (int i = 0; i < kFramecueFrames; i++) {
        left[i] = (float)i / 32768.0f;
        right[i] = -left[i];
    }
    interleavePCM(output, left, right, kFramecueFrames, true, true);
    for (int i = 0; i < kFramecueFrames; i++) {
        assert(output[i * 2] == i);
        assert(output[i * 2 + 1] == -i);
    }
    puts("PCM conversion passed: stereo float and S16, planar and interleaved, limits and byte order.");
    return 0;
}
