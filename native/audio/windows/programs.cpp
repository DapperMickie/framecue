#include "audio.hpp"
#include <audiopolicy.h>
#include <tlhelp32.h>
#include <winver.h>
#include <algorithm>
#include <map>
#include <set>
#include <vector>

namespace framecue {
namespace {
struct Process {
    DWORD id;
    FILETIME started;
    std::wstring path;

    std::wstring filename() const {
        return path.substr(path.find_last_of(L"\\/") + 1);
    }
};

bool identify(HANDLE handle, DWORD id, Process& process) {
    FILETIME exit{}, kernel{}, user{};
    DWORD length = 32768;
    std::wstring path(length, L'\0');
    if (!GetProcessTimes(handle, &process.started, &exit, &kernel, &user)
        || !QueryFullProcessImageNameW(handle, 0, path.data(), &length)
        || WaitForSingleObject(handle, 0) != WAIT_TIMEOUT) return false;
    path.resize(length);
    process.id = id;
    process.path = std::move(path);
    return true;
}

bool sameSession(DWORD pid) {
    DWORD ours = 0, theirs = 0;
    return pid && pid != GetCurrentProcessId()
        && ProcessIdToSessionId(GetCurrentProcessId(), &ours)
        && ProcessIdToSessionId(pid, &theirs) && ours == theirs;
}

bool excluded(const Process& process) {
    // A shell's process tree can encompass unrelated apps. Never treat it
    // as a single audio source, even if it owns a notification sound.
    const std::wstring name = process.filename();
    for (auto file : {L"explorer.exe", L"audiodg.exe", L"svchost.exe", L"framecue-audio.exe"}) {
        if (!_wcsicmp(name.c_str(), file)) return true;
    }
    return false;
}

std::map<DWORD, DWORD> parents() {
    std::map<DWORD, DWORD> result;
    Handle snapshot(CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0));
    if (snapshot.get() == INVALID_HANDLE_VALUE) return result;
    PROCESSENTRY32W entry{};
    entry.dwSize = sizeof(entry);
    if (Process32FirstW(snapshot.get(), &entry)) {
        do {
            result[entry.th32ProcessID] = entry.th32ParentProcessID;
        } while (Process32NextW(snapshot.get(), &entry));
    }
    return result;
}

bool findProcess(DWORD pid, Process& process) {
    if (!sameSession(pid)) return false;
    Handle handle(OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE, FALSE, pid));
    return handle && identify(handle.get(), pid, process) && !excluded(process);
}

Process rootOf(Process current, const std::map<DWORD, DWORD>& tree) {
    // Roll a browser audio utility up through matching executable paths.
    // The creation-time check avoids walking into a recycled parent PID.
    for (int depth = 0; depth < 32; ++depth) {
        const auto row = tree.find(current.id);
        Process parent{};
        if (row == tree.end() || row->second == current.id || !findProcess(row->second, parent)
            || _wcsicmp(parent.path.c_str(), current.path.c_str()) != 0
            || CompareFileTime(&parent.started, &current.started) > 0) break;
        current = std::move(parent);
    }
    return current;
}

std::wstring friendlyName(const Process& process) {
    auto fallback = process.filename();
    if (fallback.size() > 4 && !_wcsicmp(fallback.c_str() + fallback.size() - 4, L".exe")) {
        fallback.resize(fallback.size() - 4);
    }
    // Read a local executable's version resource only. Window titles and
    // command lines can contain unrelated private text.
    const auto& path = process.path;
    if (path.size() < 3 || path[1] != L':' || GetDriveTypeW(path.substr(0, 3).c_str()) != DRIVE_FIXED)
        return fallback;
    DWORD unused = 0;
    const DWORD size = GetFileVersionInfoSizeExW(FILE_VER_GET_NEUTRAL, path.c_str(), &unused);
    if (!size || size > 1024 * 1024) return fallback;
    std::vector<BYTE> bytes(size);
    if (!GetFileVersionInfoExW(FILE_VER_GET_NEUTRAL, path.c_str(), 0, size, bytes.data())) return fallback;
    struct Translation { WORD language; WORD codepage; };
    Translation* translations = nullptr;
    UINT count = 0;
    if (!VerQueryValueW(bytes.data(), L"\\VarFileInfo\\Translation",
                        reinterpret_cast<void**>(&translations), &count)) return fallback;
    for (auto field : {L"ProductName", L"FileDescription"}) {
        for (UINT i = 0; i < count / sizeof(Translation); ++i) {
            wchar_t query[96];
            swprintf_s(query, L"\\StringFileInfo\\%04x%04x\\%s",
                       translations[i].language, translations[i].codepage, field);
            wchar_t* value = nullptr;
            UINT length = 0;
            if (VerQueryValueW(bytes.data(), query, reinterpret_cast<void**>(&value), &length)
                && value && length > 1 && length <= 128) {
                std::wstring name(value, length - 1);
                for (auto& ch : name) if (ch < 32) ch = L' ';
                if (name.find_first_not_of(L' ') != std::wstring::npos) return name;
            }
        }
    }
    return fallback;
}

std::string jsonString(const std::wstring& text) {
    std::string utf8(text.size() * 4, '\0');
    int size = WideCharToMultiByte(CP_UTF8, 0, text.data(), static_cast<int>(text.size()),
                                     utf8.data(), static_cast<int>(utf8.size()), nullptr, nullptr);
    utf8.resize(size);
    std::string escaped = "\"";
    for (unsigned char ch : utf8) {
        if (ch == '"' || ch == '\\') escaped += '\\';
        escaped += ch < 32 ? ' ' : static_cast<char>(ch);
    }
    return escaped + '"';
}

void sessionsOn(IMMDevice* device, std::set<DWORD>& sessions) {
    ComPtr<IAudioSessionManager2> manager;
    ComPtr<IAudioSessionEnumerator> enumerator;
    int count = 0;
    if (FAILED(device->Activate(__uuidof(IAudioSessionManager2), CLSCTX_ALL, nullptr,
                                reinterpret_cast<void**>(manager.GetAddressOf())))
        || FAILED(manager->GetSessionEnumerator(&enumerator)) || FAILED(enumerator->GetCount(&count))) return;
    for (int i = 0; i < count; ++i) {
        ComPtr<IAudioSessionControl> control;
        ComPtr<IAudioSessionControl2> session;
        AudioSessionState state{};
        DWORD pid = 0;
        if (SUCCEEDED(enumerator->GetSession(i, &control)) && SUCCEEDED(control.As(&session))
            && SUCCEEDED(session->GetState(&state)) && state != AudioSessionStateExpired
            && session->IsSystemSoundsSession() == S_FALSE && SUCCEEDED(session->GetProcessId(&pid))) {
            sessions.insert(pid);
        }
    }
}
} // namespace

Handle openTarget(DWORD pid, const wchar_t* expectedKey) {
    Process process{};
    Handle handle(sameSession(pid)
        ? OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE, FALSE, pid) : nullptr);
    if (!handle || !identify(handle.get(), pid, process) || excluded(process))
        throw Failure{"Open the selected audio program", E_ACCESSDENIED};
    if (expectedKey && CompareStringOrdinal(process.filename().c_str(), -1, expectedKey, -1, TRUE) != CSTR_EQUAL)
        throw Failure{"Verify the selected audio program. Select it again", E_INVALIDARG};
    return handle;
}

std::string listPrograms() {
    ComPtr<IMMDeviceEnumerator> audio;
    check(CoCreateInstance(__uuidof(MMDeviceEnumerator), nullptr, CLSCTX_ALL, IID_PPV_ARGS(&audio)),
          "Open Windows audio endpoints");
    ComPtr<IMMDeviceCollection> devices;
    check(audio->EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE, &devices), "List playback endpoints");
    UINT count = 0;
    check(devices->GetCount(&count), "Count playback endpoints");
    std::set<DWORD> sessions;
    for (UINT i = 0; i < count; ++i) {
        ComPtr<IMMDevice> device;
        if (SUCCEEDED(devices->Item(i, &device))) sessionsOn(device.Get(), sessions);
    }
    const auto tree = parents();
    std::map<DWORD, Process> roots;
    for (DWORD id : sessions) {
        Process process{};
        if (!findProcess(id, process)) continue;
        auto root = rootOf(std::move(process), tree);
        roots.try_emplace(root.id, std::move(root));
    }
    std::string output = "[";
    for (const auto& entry : roots) {
        const auto& process = entry.second;
        auto key = process.filename();
        CharLowerBuffW(key.data(), static_cast<DWORD>(key.size()));
        if (output.size() > 1) output += ',';
        output += "{\"id\":\"" + std::to_string(process.id) + "\",\"name\":" + jsonString(friendlyName(process))
            + ",\"key\":" + jsonString(key) + "}";
    }
    return output + "]\n";
}
} // namespace framecue
