// Code60 Windows host helper (KB-ARCH-009 section 2.4): the operating-system primitives Node
// cannot reach on Windows, as a standalone executable with no Node or Electron ABI coupling.
//
// Usage: code60-host <operation> [arguments...]
//   inspect <path>            Prints {"owner":"current"|"other","ownerOnly":bool,
//                             "othersCanWrite":bool} for the object at <path> itself. A symbolic
//                             link, junction or other reparse point is judged as itself, never as
//                             its target.
//   mkdir-private <path>      Creates <path> and any missing parents as private directories: this
//                             user as owner and a protected list granting only this user and the
//                             system account, inherited by everything created inside. An existing
//                             directory is left as it is.
//   mkdir-private-new <path>  Creates exactly <path> the same way; fails if it exists (error 183)
//                             or its parent does not (error 3).
//   identity <pid>            Prints {"created":"<FILETIME>"} for a running process, or null.
//   run <owner-pid> <program> [args...]
//                             Runs <program> in a kill-on-close Job Object with this helper's
//                             standard handles, and exits with its exit code. The whole tree ends
//                             when the program exits, when the helper is stopped, or when the
//                             owner process exits.
//
// "current" owner means the user, or the default owner this process's token gives new objects
// (the administrators group on an elevated token), much as root owns what it creates on POSIX.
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

// The owner this process gives the objects it creates: the user, or on an elevated token the
// administrators group. Objects this process (or Node, which shares its token) made carry it.
std::vector<BYTE> defaultOwner() {
  HANDLE raw = nullptr;
  if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &raw)) fail("Cannot inspect owner");
  Handle token(raw);
  DWORD size = 0;
  GetTokenInformation(token.value, TokenOwner, nullptr, 0, &size);
  std::vector<BYTE> data(size);
  if (!size || !GetTokenInformation(token.value, TokenOwner, data.data(), size, &size))
    fail("Cannot inspect owner");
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

struct Security {
  bool ownedByCurrent = false;
  bool ownerOnly = false;
  bool othersCanWrite = false;
};

// Rights that let someone change an object or what a directory holds. Adding a new entry to a
// directory is not among them: like a POSIX sticky directory, a drive root lets every user make
// folders but not replace anyone else's. For a file, writing its contents counts too.
constexpr ACCESS_MASK kChangeRights =
    DELETE | WRITE_DAC | WRITE_OWNER | FILE_DELETE_CHILD | GENERIC_ALL;
constexpr ACCESS_MASK kFileWriteRights = FILE_WRITE_DATA | FILE_APPEND_DATA | GENERIC_WRITE;

// An app package or capability identity (S-1-15-...). Only sandboxed apps running as this same
// user can use what it grants, so for others-can-write it counts as the user, not someone else.
bool isAppPackage(PSID sid) {
  const SID_IDENTIFIER_AUTHORITY appPackage = SECURITY_APP_PACKAGE_AUTHORITY;
  const PSID_IDENTIFIER_AUTHORITY authority = GetSidIdentifierAuthority(sid);
  return authority != nullptr && memcmp(authority, &appPackage, sizeof(appPackage)) == 0;
}

// Owner, owner-only and others-can-write status of an open object.
Security securityOf(HANDLE object) {
  BY_HANDLE_FILE_INFORMATION info{};
  if (!GetFileInformationByHandle(object, &info)) fail("Cannot inspect object");
  const bool directory = (info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) != 0;
  PSID owner = nullptr;
  PACL acl = nullptr;
  PSECURITY_DESCRIPTOR descriptor = nullptr;
  const DWORD error =
      GetSecurityInfo(object, SE_FILE_OBJECT,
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
  BYTE administrators[SECURITY_MAX_SID_SIZE];
  DWORD administratorsSize = sizeof(administrators);
  if (!CreateWellKnownSid(WinBuiltinAdministratorsSid, nullptr, administrators,
                          &administratorsSize))
    fail("Cannot name the administrators group");

  const auto creator = defaultOwner();
  const PSID ownDefault = reinterpret_cast<const TOKEN_OWNER*>(creator.data())->Owner;

  Security result;
  // Owned by this user, or by whatever this process makes its objects' owner, as root on POSIX
  // owns what it creates. A token that is not elevated has the user as its default owner, so
  // there this is the user alone.
  result.ownedByCurrent =
      owner != nullptr && (EqualSid(owner, current) || EqualSid(owner, ownDefault));
  // A missing DACL grants everyone everything.
  if (acl == nullptr) {
    result.othersCanWrite = true;
    return result;
  }
  // Owner-only: every entry that grants anything, including one that only passes to children,
  // names this user or the operating system.
  // Others can write: an entry that applies to this object grants change rights to someone other
  // than this user, the operating system or the administrators group, which, like root on POSIX,
  // can change anything anyway.
  // Deny entries only take access away. Any other entry type is not understood, so it fails both
  // checks rather than being ignored.
  result.ownerOnly = true;
  const ACCESS_MASK change = kChangeRights | (directory ? 0 : kFileWriteRights);
  for (DWORD i = 0; i < acl->AceCount; ++i) {
    void* raw = nullptr;
    if (!GetAce(acl, i, &raw)) fail("Cannot read object ACL");
    const auto header = static_cast<const ACE_HEADER*>(raw);
    if (header->AceType == ACCESS_DENIED_ACE_TYPE) continue;
    if (header->AceType != ACCESS_ALLOWED_ACE_TYPE) {
      result.ownerOnly = false;
      result.othersCanWrite = true;
      continue;
    }
    const auto ace = static_cast<ACCESS_ALLOWED_ACE*>(raw);
    const PSID sid = &ace->SidStart;
    const bool isUser = EqualSid(sid, current) != FALSE;
    const bool operatingSystem = EqualSid(sid, system) != FALSE;
    if (!isUser && !operatingSystem) result.ownerOnly = false;
    if (!(header->AceFlags & INHERIT_ONLY_ACE) && !isUser && !operatingSystem &&
        !EqualSid(sid, administrators) && !isAppPackage(sid) && (ace->Mask & change))
      result.othersCanWrite = true;
  }
  return result;
}

// Opens the object at `path` itself (OPEN_REPARSE_POINT), so a link is never followed to a
// target someone else chose.
HANDLE openObject(const std::wstring& path) {
  return CreateFileW(path.c_str(), READ_CONTROL,
                     FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr,
                     OPEN_EXISTING, FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS,
                     nullptr);
}

void inspect(const std::wstring& input) {
  const std::wstring path = localPath(input);
  Handle object(openObject(path));
  if (object.value == INVALID_HANDLE_VALUE) fail("Cannot open object");
  const Security security = securityOf(object.value);
  write(GetStdHandle(STD_OUTPUT_HANDLE),
        std::string("{\"owner\":\"") + (security.ownedByCurrent ? "current" : "other") +
            "\",\"ownerOnly\":" + (security.ownerOnly ? "true" : "false") +
            ",\"othersCanWrite\":" + (security.othersCanWrite ? "true" : "false") + "}\n");
}

// The security a new private directory gets: this user as owner, named explicitly because an
// elevated token's default owner is the administrators group, and a protected access list that
// grants full access to this user and the system account, inherited by everything created in it.
struct PrivateDescriptor {
  PSECURITY_DESCRIPTOR descriptor = nullptr;
  SECURITY_ATTRIBUTES attributes{sizeof(SECURITY_ATTRIBUTES), nullptr, FALSE};
  PrivateDescriptor() {
    const auto user = currentUser();
    LPWSTR sid = nullptr;
    if (!ConvertSidToStringSidW(reinterpret_cast<const TOKEN_USER*>(user.data())->User.Sid, &sid))
      fail("Cannot name the user");
    const std::wstring owner(sid);
    LocalFree(sid);
    const std::wstring sddl = L"O:" + owner + L"D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;" + owner + L")";
    if (!ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl.c_str(), SDDL_REVISION_1,
                                                              &descriptor, nullptr))
      fail("Cannot describe a private directory");
    attributes.lpSecurityDescriptor = descriptor;
  }
  ~PrivateDescriptor() { LocalFree(descriptor); }
  PrivateDescriptor(const PrivateDescriptor&) = delete;
  PrivateDescriptor& operator=(const PrivateDescriptor&) = delete;
};

std::wstring parentOf(const std::wstring& path) {
  const size_t separator = path.find_last_of(L'\\');
  return separator == std::wstring::npos || separator < 2 ? path
                                                          : path.substr(0, separator == 2 ? 3 : separator);
}

bool isDirectory(const std::wstring& path) {
  const DWORD attributes = GetFileAttributesW(path.c_str());
  return attributes != INVALID_FILE_ATTRIBUTES && (attributes & FILE_ATTRIBUTE_DIRECTORY);
}

// Confirms that what now exists at `path` is the private directory just made: a real directory,
// not a link, owned by this user and usable by nobody else.
void verifyCreated(const std::wstring& path) {
  Handle object(openObject(path));
  if (object.value == INVALID_HANDLE_VALUE) fail("Cannot open the new directory");
  BY_HANDLE_FILE_INFORMATION info{};
  if (!GetFileInformationByHandle(object.value, &info)) fail("Cannot inspect the new directory");
  if (!(info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) ||
      (info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT))
    throw std::runtime_error("The new private directory was replaced");
  const Security security = securityOf(object.value);
  if (!security.ownedByCurrent || !security.ownerOnly)
    throw std::runtime_error("The new private directory is not private");
}

// Creates `path` as a private directory. Like `mkdir -p`, missing parents are created too, each
// private, and an existing directory is left as it is. With `exclusive`, the parent must exist
// and so must not `path` (Windows error 183), as a lock directory needs.
void makeDirectory(const std::wstring& path, bool exclusive, const PrivateDescriptor& security) {
  if (!exclusive) {
    if (isDirectory(path)) return;
    const std::wstring parent = parentOf(path);
    if (parent == path) throw std::runtime_error("Cannot create a volume root");
    makeDirectory(parent, false, security);
  }
  if (!CreateDirectoryW(path.c_str(), const_cast<SECURITY_ATTRIBUTES*>(&security.attributes))) {
    const DWORD error = GetLastError();
    // Another process made it first: an ordinary create accepts the directory as it is.
    if (!exclusive && error == ERROR_ALREADY_EXISTS && isDirectory(path)) return;
    fail("Cannot create private directory", error);
  }
  verifyCreated(path);
}

// When a running process started, as a FILETIME: unique to that process across reboots, so a
// reused process ID never matches. Prints null when no such process is running.
void identity(const std::wstring& text) {
  if (text.empty() || text.size() > 10 || text.find_first_not_of(L"0123456789") != std::wstring::npos)
    throw std::runtime_error("Invalid process ID");
  const unsigned long long number = std::stoull(text);
  if (number == 0 || number > 0xFFFFFFFFull) throw std::runtime_error("Invalid process ID");
  Handle process(OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, static_cast<DWORD>(number)));
  if (!process.value) {
    if (GetLastError() == ERROR_INVALID_PARAMETER) {
      write(GetStdHandle(STD_OUTPUT_HANDLE), "null\n");
      return;
    }
    fail("Cannot inspect process");
  }
  // A handle can outlive its process; an exited process is not the one asked about.
  DWORD exitCode = 0;
  if (!GetExitCodeProcess(process.value, &exitCode)) fail("Cannot inspect process");
  if (exitCode != STILL_ACTIVE) {
    write(GetStdHandle(STD_OUTPUT_HANDLE), "null\n");
    return;
  }
  FILETIME created{}, exited{}, kernel{}, user{};
  if (!GetProcessTimes(process.value, &created, &exited, &kernel, &user))
    fail("Cannot inspect process");
  const unsigned long long value =
      (static_cast<unsigned long long>(created.dwHighDateTime) << 32) | created.dwLowDateTime;
  write(GetStdHandle(STD_OUTPUT_HANDLE), "{\"created\":\"" + std::to_string(value) + "\"}\n");
}

// One argument quoted for CommandLineToArgvW and the Microsoft C runtime, which every program
// started here parses its command line with. Batch files parse differently and are never run.
std::wstring quote(const std::wstring& value) {
  if (!value.empty() && value.find_first_of(L" \t\n\v\"") == std::wstring::npos) return value;
  std::wstring result = L"\"";
  size_t slashes = 0;
  for (wchar_t c : value) {
    if (c == L'\\') {
      ++slashes;
      continue;
    }
    result.append(slashes * (c == L'"' ? 2 : 1), L'\\');
    slashes = 0;
    if (c == L'"') result += L'\\';
    result += c;
  }
  result.append(slashes * 2, L'\\');
  return result + L'"';
}

// Runs a program as an owned process tree: it and everything it starts belong to a Job Object
// that kills them all when its last handle closes. Only this helper holds that handle, so the
// tree ends when the program exits, when this helper is stopped, or when the owner process that
// started this helper exits. The program shares this helper's standard handles, working
// directory and environment. This helper exits with the program's exit code.
int run(int argc, wchar_t** argv) {
  if (argc < 4) throw std::runtime_error("Invalid launch");
  const std::wstring ownerText(argv[2]);
  if (ownerText.empty() || ownerText.size() > 10 ||
      ownerText.find_first_not_of(L"0123456789") != std::wstring::npos)
    throw std::runtime_error("Invalid owner process ID");
  const unsigned long long ownerPid = std::stoull(ownerText);
  if (ownerPid == 0 || ownerPid > 0xFFFFFFFFull) throw std::runtime_error("Invalid owner process ID");
  Handle owner(OpenProcess(SYNCHRONIZE, FALSE, static_cast<DWORD>(ownerPid)));
  if (!owner.value) fail("Cannot watch the owner process");

  Handle job(CreateJobObjectW(nullptr, nullptr));
  if (!job.value) fail("Cannot create the process tree's job");
  JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits{};
  limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
  if (!SetInformationJobObject(job.value, JobObjectExtendedLimitInformation, &limits,
                               sizeof(limits)))
    fail("Cannot configure the process tree's job");

  std::wstring command;
  for (int i = 3; i < argc; ++i) {
    if (i != 3) command += L' ';
    command += quote(argv[i]);
  }
  // The program inherits exactly the three standard handles, nothing else this helper holds.
  HANDLE handles[3]{};
  const DWORD standard[] = {STD_INPUT_HANDLE, STD_OUTPUT_HANDLE, STD_ERROR_HANDLE};
  for (int i = 0; i < 3; ++i)
    if (!DuplicateHandle(GetCurrentProcess(), GetStdHandle(standard[i]), GetCurrentProcess(),
                         &handles[i], 0, TRUE, DUPLICATE_SAME_ACCESS))
      fail("Cannot pass on standard handles");
  Handle input(handles[0]), output(handles[1]), error(handles[2]);
  SIZE_T attributeSize = 0;
  InitializeProcThreadAttributeList(nullptr, 1, 0, &attributeSize);
  std::vector<BYTE> attributeBuffer(attributeSize);
  const auto attributes = reinterpret_cast<LPPROC_THREAD_ATTRIBUTE_LIST>(attributeBuffer.data());
  if (!InitializeProcThreadAttributeList(attributes, 1, 0, &attributeSize))
    fail("Cannot limit handle inheritance");
  if (!UpdateProcThreadAttribute(attributes, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST, handles,
                                 sizeof(handles), nullptr, nullptr))
    fail("Cannot limit handle inheritance");
  STARTUPINFOEXW startup{};
  startup.StartupInfo.cb = sizeof(startup);
  startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
  startup.StartupInfo.hStdInput = handles[0];
  startup.StartupInfo.hStdOutput = handles[1];
  startup.StartupInfo.hStdError = handles[2];
  startup.lpAttributeList = attributes;
  PROCESS_INFORMATION child{};
  // Suspended until it is in the job, so nothing it starts can escape the tree.
  const BOOL created = CreateProcessW(
      argv[3], command.data(), nullptr, nullptr, TRUE,
      CREATE_SUSPENDED | CREATE_NO_WINDOW | EXTENDED_STARTUPINFO_PRESENT | CREATE_UNICODE_ENVIRONMENT,
      nullptr, nullptr, &startup.StartupInfo, &child);
  const DWORD createError = GetLastError();
  DeleteProcThreadAttributeList(attributes);
  if (!created) fail("Cannot start the program", createError);
  Handle process(child.hProcess), thread(child.hThread);
  if (!AssignProcessToJobObject(job.value, process.value)) {
    TerminateProcess(process.value, 1);
    fail("Cannot place the program in its job");
  }
  if (ResumeThread(thread.value) == static_cast<DWORD>(-1)) {
    TerminateJobObject(job.value, 1);
    fail("Cannot resume the program");
  }

  const HANDLE waits[] = {process.value, owner.value};
  const DWORD woke = WaitForMultipleObjects(2, waits, FALSE, INFINITE);
  DWORD code = 1;
  if (woke == WAIT_OBJECT_0 && !GetExitCodeProcess(process.value, &code)) code = 1;
  // The program has exited, or its owner has: either way nothing it started may outlive it.
  TerminateJobObject(job.value, 1);
  return static_cast<int>(code);
}

}  // namespace

int wmain(int argc, wchar_t** argv) {
  try {
    if (argc < 2) throw std::runtime_error("Missing operation");
    const std::wstring operation(argv[1]);
    if (operation == L"run") return run(argc, argv);
    if (operation == L"inspect" && argc == 3) {
      inspect(argv[2]);
    } else if (operation == L"identity" && argc == 3) {
      identity(argv[2]);
    } else if ((operation == L"mkdir-private" || operation == L"mkdir-private-new") && argc == 3) {
      const PrivateDescriptor security;
      makeDirectory(localPath(argv[2]), operation == L"mkdir-private-new", security);
    } else {
      throw std::runtime_error("Invalid operation");
    }
    return 0;
  } catch (const std::exception& error) {
    std::fprintf(stderr, "Code60 Windows helper: %s\n", error.what());
    return 1;
  }
}
