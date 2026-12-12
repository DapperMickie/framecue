#include "audio.hpp"
#include <cstdio>
#include <string_view>

namespace framecue {
bool writeAll(HANDLE output, const void* bytes, DWORD size) {
    auto data = static_cast<const BYTE*>(bytes);
    while (size) {
        DWORD written = 0;
        if (!WriteFile(output, data, size, &written, nullptr) || !written) return false;
        data += written;
        size -= written;
    }
    return true;
}

static int run(int argc, wchar_t** argv) {
    if (argc == 2 && std::wstring_view(argv[1]) == L"list") {
        const auto json = listPrograms();
        return writeAll(GetStdHandle(STD_OUTPUT_HANDLE), json.data(), static_cast<DWORD>(json.size())) ? 0 : 1;
    }
    if ((argc == 3 || argc == 4) && std::wstring_view(argv[1]) == L"capture") {
        const std::wstring_view id(argv[2]);
        if (!id.empty() && id.size() <= 10 && id.front() != L'0'
            && id.find_first_not_of(L"0123456789") == std::wstring_view::npos) {
            const auto pid = std::wcstoull(argv[2], nullptr, 10);
            if (pid <= MAXDWORD) return capture(static_cast<DWORD>(pid), argc == 4 ? argv[3] : nullptr);
        }
    }
    std::fputs("Usage: framecue-audio list | capture <positive PID> [executable-name]\n", stderr);
    return 2;
}
} // namespace framecue

int wmain(int argc, wchar_t** argv) {
    int code = 1;
    const auto init = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
    try {
        framecue::check(init, "Initialize Windows audio");
        code = framecue::run(argc, argv);
    } catch (const framecue::Failure& error) {
        std::fprintf(stderr, "%s failed (0x%08lX).\n", error.operation, static_cast<unsigned long>(error.result));
    } catch (...) {
        std::fputs("Unable to process application audio.\n", stderr);
    }
    if (SUCCEEDED(init)) CoUninitialize();
    return code;
}
