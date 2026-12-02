// Code60 Windows host helper (KB-ARCH-009 section 2.4): the operating-system primitives Node
// cannot reach on Windows, as a standalone executable with no Node or Electron ABI coupling.
//
// Usage: code60-host <operation> [arguments...]
//   inspect <path>  Prints {"owner":"current"|"other","ownerOnly":true|false} for the object at
//                   <path> itself. A symbolic link, junction or other reparse point is judged as
//                   itself, never as its target.
//
// Output goes to stdout. On failure the helper prints one line to stderr,
// "Code60 Windows helper: <message> (Windows error <n>)", and exits with status 1.
#define NOMINMAX
#include <windows.h>
#include <aclapi.h>
#include <sddl.h>
#include <cstdio>
#include <memory>
#include <stdexcept>
#include <string>
#include <vector>

namespace {

struct Handle {
  HANDLE value = INVALID_HANDLE_VALUE;
  explicit Handle(HANDLE h = INVALID_HANDLE_VALUE) : value(h) {}
  ~Handle() {
    if (value && value != INVALID_HANDLE_VALUE) CloseHandle(value);
  }
  Handle(const Handle&) = delete;
  Handle& operator=(const Handle&) = delete;
};

[[noreturn]] void fail(const char* operation, DWORD error = GetLastError()) {
  throw std::runtime_error(std::string(operation) + " (Windows error " + std::to_string(error) +
                           ")");
}

void write(HANDLE output, const std::string& data) {
  size_t offset = 0;
  while (offset < data.size()) {
    DWORD written = 0;
    if (!WriteFile(output, data.data() + offset, static_cast<DWORD>(data.size() - offset),
                   &written, nullptr) ||
        !written)
      fail("Write failed");
    offset += written;
  }
}

// The user this helper runs as. On an elevated token this is still the account, never the
// administrators group a new object would otherwise default to as its owner.
std::vector<BYTE> currentUser() {
  HANDLE raw = nullptr;
  if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &raw)) fail("Cannot inspect user");
  Handle token(raw);
  DWORD size = 0;
  GetTokenInformation(token.value, TokenUser, nullptr, 0, &size);
  std::vector<BYTE> data(size);
  if (!size || !GetTokenInformation(token.value, TokenUser, data.data(), size, &size))
    fail("Cannot inspect user");
  return data;
}

// A local absolute path on a drive. UNC and device paths, alternate data streams and paths at
// or above MAX_PATH are refused rather than interpreted.
std::wstring localPath(const std::wstring& path) {
  if (path.size() < 3 || path.size() > 247 || path.find(L'\0') != std::wstring::npos ||
      path[1] != L':' || (path[2] != L'\\' && path[2] != L'/') ||
      path.find(L':', 2) != std::wstring::npos)
    throw std::runtime_error("Unsupported Windows path (use a local absolute path below 248 characters)");
  wchar_t result[MAX_PATH];
  const DWORD length = GetFullPathNameW(path.c_str(), MAX_PATH, result, nullptr);
  if (!length || length >= MAX_PATH) fail("Unsupported Windows path");
  return result;
}

// Owner and owner-only status of one object. The handle is opened on the object itself
// (OPEN_REPARSE_POINT), so a link is never followed to a target someone else chose.
void inspect(const std::wstring& input) {
  const std::wstring path = localPath(input);
  Handle object(CreateFileW(path.c_str(), READ_CONTROL,
                            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr,
                            OPEN_EXISTING,
                            FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS, nullptr));
  if (object.value == INVALID_HANDLE_VALUE) fail("Cannot open object");
  PSID owner = nullptr;
  PACL acl = nullptr;
  PSECURITY_DESCRIPTOR descriptor = nullptr;
  const DWORD error =
      GetSecurityInfo(object.value, SE_FILE_OBJECT,
                      OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION, &owner, nullptr,
                      &acl, nullptr, &descriptor);
  if (error != ERROR_SUCCESS) fail("Cannot read object security", error);
  std::unique_ptr<void, decltype(&LocalFree)> guard(descriptor, LocalFree);

  const auto user = currentUser();
  const PSID current = reinterpret_cast<const TOKEN_USER*>(user.data())->User.Sid;
  BYTE system[SECURITY_MAX_SID_SIZE];
  DWORD systemSize = sizeof(system);
  if (!CreateWellKnownSid(WinLocalSystemSid, nullptr, system, &systemSize))
    fail("Cannot name the system account");

  const bool ownedByCurrent = owner != nullptr && EqualSid(owner, current);
  // A missing DACL grants everyone everything. Otherwise every entry that grants anything,
  // including one that only passes to children, must name this user or the operating system.
  // Deny entries only take access away. Any other entry type is not understood, so it fails
  // the check rather than being ignored.
  bool ownerOnly = acl != nullptr;
  for (DWORD i = 0; ownerOnly && i < acl->AceCount; ++i) {
    void* raw = nullptr;
    if (!GetAce(acl, i, &raw)) fail("Cannot read object ACL");
    const auto header = static_cast<const ACE_HEADER*>(raw);
    if (header->AceType == ACCESS_DENIED_ACE_TYPE) continue;
    if (header->AceType != ACCESS_ALLOWED_ACE_TYPE) {
      ownerOnly = false;
      break;
    }
    const auto ace = static_cast<ACCESS_ALLOWED_ACE*>(raw);
    const PSID sid = &ace->SidStart;
    if (!EqualSid(sid, current) && !EqualSid(sid, system)) ownerOnly = false;
  }
  write(GetStdHandle(STD_OUTPUT_HANDLE),
        std::string("{\"owner\":\"") + (ownedByCurrent ? "current" : "other") +
            "\",\"ownerOnly\":" + (ownerOnly ? "true" : "false") + "}\n");
}

}  // namespace

int wmain(int argc, wchar_t** argv) {
  try {
    if (argc < 2) throw std::runtime_error("Missing operation");
    const std::wstring operation(argv[1]);
    if (operation == L"inspect" && argc == 3)
      inspect(argv[2]);
    else
      throw std::runtime_error("Invalid operation");
    return 0;
  } catch (const std::exception& error) {
    std::fprintf(stderr, "Code60 Windows helper: %s\n", error.what());
    return 1;
  }
}
