// Verification only. Uses the default render device without modifying its
// volume, mute setting or routing. The peak is 16 / 32768, about -66 dBFS.
#include <windows.h>
#include <mmsystem.h>
#include <cmath>
#include <cstdio>
#include <string>
#include <vector>

static int play(unsigned hz) {
    constexpr DWORD rate = 48000;
    WAVEFORMATEX format{WAVE_FORMAT_PCM, 2, rate, 4 * rate, 4, 16, 0};
    HWAVEOUT device{};
    if (waveOutOpen(&device, WAVE_MAPPER, &format, 0, 0, CALLBACK_NULL) != MMSYSERR_NOERROR) return 2;
    std::vector<short> samples(rate * 2);
    for (unsigned i = 0; i < rate; ++i) {
        const auto value = std::lround(16 * std::sin(i * (6.283185307179586 * hz / rate)));
        samples[i * 2] = samples[i * 2 + 1] = static_cast<short>(value);
    }
    WAVEHDR block{};
    block.lpData = reinterpret_cast<char*>(samples.data());
    block.dwBufferLength = static_cast<DWORD>(samples.size() * sizeof(short));
    block.dwFlags = WHDR_BEGINLOOP | WHDR_ENDLOOP;
    block.dwLoops = 180;
    if (waveOutPrepareHeader(device, &block, sizeof(block)) != MMSYSERR_NOERROR
        || waveOutWrite(device, &block, sizeof(block)) != MMSYSERR_NOERROR) return 3;
    std::printf("%lu\n", GetCurrentProcessId());
    std::fflush(stdout);
    char ignored;
    DWORD count;
    ReadFile(GetStdHandle(STD_INPUT_HANDLE), &ignored, sizeof(ignored), &count, nullptr);
    waveOutReset(device);
    waveOutUnprepareHeader(device, &block, sizeof(block));
    waveOutClose(device);
    return 0;
}

int wmain(int argc, wchar_t** argv) {
    if (argc != 2) return 1;
    const std::wstring mode(argv[1]);
    if (mode == L"child") return play(710);
    if (mode == L"other") return play(1790);
    if (mode != L"tree") return 1;
    // The root itself is silent. Its same-executable child owns the audio
    // session, mirroring a Chromium browser and its audio process.
    wchar_t file[32768];
    const DWORD size = GetModuleFileNameW(nullptr, file, 32768);
    if (!size || size >= 32768) return 4;
    std::wstring command = L"\"" + std::wstring(file) + L"\" child";
    STARTUPINFOW start{};
    start.cb = sizeof(start);
    start.dwFlags = STARTF_USESTDHANDLES;
    start.hStdInput = GetStdHandle(STD_INPUT_HANDLE);
    start.hStdOutput = GetStdHandle(STD_OUTPUT_HANDLE);
    start.hStdError = GetStdHandle(STD_ERROR_HANDLE);
    PROCESS_INFORMATION process{};
    if (!CreateProcessW(file, command.data(), nullptr, nullptr, TRUE, CREATE_NO_WINDOW,
                        nullptr, nullptr, &start, &process)) return 5;
    CloseHandle(process.hThread);
    WaitForSingleObject(process.hProcess, INFINITE);
    DWORD result = 1;
    GetExitCodeProcess(process.hProcess, &result);
    CloseHandle(process.hProcess);
    return static_cast<int>(result);
}
