#pragma once
#include <windows.h>
#include <mmdeviceapi.h>
#include <wrl/client.h>
#include <memory>
#include <string>

namespace framecue {
using Microsoft::WRL::ComPtr;

struct CloseHandleOnce {
    void operator()(HANDLE value) const noexcept {
        if (value && value != INVALID_HANDLE_VALUE) CloseHandle(value);
    }
};
using Handle = std::unique_ptr<void, CloseHandleOnce>;

struct Failure {
    const char* operation;
    HRESULT result;
};
inline void check(HRESULT result, const char* operation) {
    if (FAILED(result)) throw Failure{operation, result};
}
inline void checkWin(BOOL result, const char* operation) {
    if (!result) throw Failure{operation, HRESULT_FROM_WIN32(GetLastError())};
}

constexpr DWORD sampleRate = 48000;
constexpr DWORD frameBytes = 2 * sizeof(short);
std::string listPrograms();
Handle openTarget(DWORD pid, const wchar_t* expectedKey);
int capture(DWORD pid, const wchar_t* expectedKey);
bool writeAll(HANDLE output, const void* bytes, DWORD size);
} // namespace framecue
