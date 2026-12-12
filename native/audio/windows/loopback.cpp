#include "audio.hpp"
#include <audioclient.h>
#include <audioclientactivationparams.h>
#include <wrl/implements.h>
#include <cstring>
#include <thread>
#include <vector>

namespace framecue {
namespace {
using namespace Microsoft::WRL;

Handle event() {
    Handle value(CreateEventW(nullptr, TRUE, FALSE, nullptr));
    checkWin(value != nullptr, "Create audio signal");
    return value;
}

// No commands are accepted on stdin. The parent's open pipe owns the session.
// A blocked stdout write must also yield promptly if the recorder disappears.
class Connection {
    Handle stop_ = event();
    Handle done_ = event();
    Handle owner_{OpenThread(THREAD_TERMINATE, FALSE, GetCurrentThreadId())};
    std::thread watcher_;
public:
    Connection() {
        checkWin(owner_ != nullptr, "Open audio thread");
        watcher_ = std::thread([this] {
            HANDLE input = GetStdHandle(STD_INPUT_HANDLE);
            BYTE ignored[256];
            DWORD count = 0;
            while (WaitForSingleObject(done_.get(), 0) == WAIT_TIMEOUT &&
                   ReadFile(input, ignored, sizeof(ignored), &count, nullptr) && count) {}
            SetEvent(stop_.get());
            while (WaitForSingleObject(done_.get(), 25) == WAIT_TIMEOUT) {
                CancelSynchronousIo(owner_.get());
            }
        });
    }
    HANDLE stop() const { return stop_.get(); }
    ~Connection() {
        SetEvent(done_.get());
        // A read could just be starting. Retrying while waiting closes that race.
        do {
            CancelSynchronousIo(watcher_.native_handle());
        } while (WaitForSingleObject(watcher_.native_handle(), 25) == WAIT_TIMEOUT);
        watcher_.join();
    }
};

class Activation final : public RuntimeClass<RuntimeClassFlags<ClassicCom>,
                                             IActivateAudioInterfaceCompletionHandler, FtmBase> {
public:
    Handle ready{CreateEventW(nullptr, TRUE, FALSE, nullptr)};
    HRESULT result = E_PENDING;
    ComPtr<IAudioClient> client;

    HRESULT STDMETHODCALLTYPE ActivateCompleted(IActivateAudioInterfaceAsyncOperation* operation) override {
        HRESULT activation = E_PENDING;
        ComPtr<IUnknown> unknown;
        result = operation->GetActivateResult(&activation, &unknown);
        if (SUCCEEDED(result)) result = activation;
        if (SUCCEEDED(result)) result = unknown ? unknown.As(&client) : E_NOINTERFACE;
        SetEvent(ready.get());
        return S_OK;
    }
};

ComPtr<IAudioClient> activate(DWORD pid, HANDLE target, HANDLE stop) {
    // This is always INCLUDE_TARGET_PROCESS_TREE. Never fall back to a
    // physical endpoint, which would expose every program's audio.
    AUDIOCLIENT_ACTIVATION_PARAMS settings{};
    settings.ActivationType = AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK;
    settings.ProcessLoopbackParams.TargetProcessId = pid;
    settings.ProcessLoopbackParams.ProcessLoopbackMode = PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE;
    PROPVARIANT params{};
    params.vt = VT_BLOB;
    params.blob.cbSize = sizeof(settings);
    params.blob.pBlobData = reinterpret_cast<BYTE*>(&settings);
    auto completion = Make<Activation>();
    if (!completion || !completion->ready) throw Failure{"Create audio callback", E_OUTOFMEMORY};
    ComPtr<IActivateAudioInterfaceAsyncOperation> pending;
    check(ActivateAudioInterfaceAsync(VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK, __uuidof(IAudioClient),
                                     &params, completion.Get(), &pending),
          "Request process audio (Windows build 20348 or newer required)");
    const HANDLE handles[] = {stop, target, completion->ready.get()};
    const DWORD result = WaitForMultipleObjects(3, handles, FALSE, 12000);
    if (result == WAIT_OBJECT_0) return {};
    if (result == WAIT_OBJECT_0 + 1) throw Failure{"Program closed before capture", E_ABORT};
    if (result != WAIT_OBJECT_0 + 2) throw Failure{"Wait for audio activation", E_PENDING};
    check(completion->result, "Activate process audio (Windows build 20348 or newer required)");
    return completion->client;
}

struct StopAudio {
    IAudioClient* client;
    ~StopAudio() { client->Stop(); }
};
} // namespace

int capture(DWORD pid, const wchar_t* expectedKey) {
    auto target = openTarget(pid, expectedKey);
    Connection host;
    auto client = activate(pid, target.get(), host.stop());
    if (!client) return 0;
    WAVEFORMATEX format{};
    format.wFormatTag = WAVE_FORMAT_PCM;
    format.nChannels = 2;
    format.nSamplesPerSec = sampleRate;
    format.wBitsPerSample = 16;
    format.nBlockAlign = frameBytes;
    format.nAvgBytesPerSec = sampleRate * frameBytes;
    constexpr DWORD flags = AUDCLNT_STREAMFLAGS_LOOPBACK | AUDCLNT_STREAMFLAGS_EVENTCALLBACK
                          | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM;
    check(client->Initialize(AUDCLNT_SHAREMODE_SHARED, flags, 0, 0, &format, nullptr),
          "Initialize 48 kHz stereo process audio");
    Handle samples(CreateEventW(nullptr, FALSE, FALSE, nullptr));
    checkWin(samples != nullptr, "Create packet signal");
    check(client->SetEventHandle(samples.get()), "Register packet signal");
    ComPtr<IAudioCaptureClient> stream;
    check(client->GetService(IID_PPV_ARGS(&stream)), "Open capture stream");
    check(client->Start(), "Start process audio");
    StopAudio stop{client.Get()};
    if (!writeAll(GetStdHandle(STD_ERROR_HANDLE), "READY\n", 6)) return 0;

    HANDLE output = GetStdHandle(STD_OUTPUT_HANDLE);
    const HANDLE handles[] = {host.stop(), target.get(), samples.get()};
    std::vector<BYTE> packet;
    for (;;) {
        const DWORD wake = WaitForMultipleObjects(3, handles, FALSE, 250);
        if (wake == WAIT_OBJECT_0) return 0;
        if (wake == WAIT_OBJECT_0 + 1) throw Failure{"Audio program exited", E_ABORT};
        if (wake == WAIT_TIMEOUT) {
            // Some drivers don't post events for a completely idle session.
            DWORD written = 0;
            if (!WriteFile(output, "", 0, &written, nullptr)) return 0;
        } else if (wake != WAIT_OBJECT_0 + 2) {
            throw Failure{"Wait for audio packet", E_FAIL};
        }
        for (;;) {
            if (WaitForSingleObject(host.stop(), 0) == WAIT_OBJECT_0) return 0;
            UINT32 frames = 0;
            check(stream->GetNextPacketSize(&frames), "Read audio packet size");
            if (!frames) break;
            BYTE* audio = nullptr;
            DWORD state = 0;
            const auto result = stream->GetBuffer(&audio, &frames, &state, nullptr, nullptr);
            if (result == AUDCLNT_S_BUFFER_EMPTY) break;
            check(result, "Acquire audio packet");
            if (frames > sampleRate * 2) {
                stream->ReleaseBuffer(frames);
                throw Failure{"Invalid packet length", E_UNEXPECTED};
            }
            const auto bytes = frames * frameBytes;
            // Do not retain the WASAPI buffer while waiting on stdout backpressure.
            packet.resize(bytes);
            if (!audio || (state & AUDCLNT_BUFFERFLAGS_SILENT)) std::memset(packet.data(), 0, bytes);
            else std::memcpy(packet.data(), audio, bytes);
            check(stream->ReleaseBuffer(frames), "Release audio packet");
            if (!writeAll(output, packet.data(), bytes)) return 0;
        }
    }
}
} // namespace framecue
