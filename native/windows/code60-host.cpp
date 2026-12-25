// Code60 Windows host helper: the operating-system primitives Node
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
//                             when the program exits, when the owner closes the control channel
//                             (file descriptor 3), when the helper is stopped, or when the owner
//                             process exits. Except when the helper itself is stopped, it exits
//                             only once no process is left in the job.
//   stop-tree <pid>           Ends <pid> and every process it started, found by parent process ID
//                             and creation time, so a reused ID is never taken for a child. A
//                             process that is already gone is not an error.
//   pty <cols> <rows> <shell> [args...]
//                             Runs <shell> on a pseudo-console (ConPTY) in a kill-on-close Job
//                             Object, with the POSIX PTY helper's protocol: stdin in, rendered
//                             output on stdout, control lines on file descriptor 3.
//   open-with-apps <path>     Prints {"apps":[{"id":"<program>","name":"<name>"}],
//                             "defaultApp":"<program>"|null}: the programs the shell's association
//                             handlers recommend for a file's type, or File Explorer for a folder.
//   open-with <path> <program>
//                             Opens <path> through the registered handler named <program>.
//   open-with-other <path>    Shows the system's Open With dialog for a file, which opens it in the
//                             program the person picks. Prints "opened" or "cancelled".
//   open-default <path>       Opens <path> with the shell's default verb.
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
#include <io.h>
#include <tlhelp32.h>
#include <shellapi.h>
#include <shlobj.h>
#include <shlwapi.h>
#include <shobjidl.h>
#include <algorithm>
#include <cstdio>
#include <memory>
#include <stdexcept>
#include <string>
#include <utility>
#include <vector>

#pragma comment(lib, "ole32.lib")
#pragma comment(lib, "shell32.lib")
#pragma comment(lib, "shlwapi.lib")
#pragma comment(lib, "uuid.lib")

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
// The longest path Windows accepts in its extended-length form, in UTF-16 code units.
constexpr size_t kMaxPathLength = 32000;

std::wstring localPath(const std::wstring& path) {
  if (path.size() < 3 || path.size() > kMaxPathLength || path.find(L'\0') != std::wstring::npos ||
      path[1] != L':' || (path[2] != L'\\' && path[2] != L'/') ||
      path.find(L':', 2) != std::wstring::npos)
    throw std::runtime_error("Unsupported Windows path (use a local absolute path)");
  const DWORD needed = GetFullPathNameW(path.c_str(), 0, nullptr, nullptr);
  if (!needed || needed > kMaxPathLength) fail("Unsupported Windows path");
  std::wstring result(needed, L'\0');
  const DWORD length = GetFullPathNameW(path.c_str(), needed, result.data(), nullptr);
  if (!length || length >= needed) fail("Unsupported Windows path");
  result.resize(length);
  return result;
}

// The extended-length form of a full local path (`\\?\C:\...`), which every file API accepts
// beyond MAX_PATH. `localPath` has already normalized it, as this form is used verbatim.
std::wstring extended(const std::wstring& path) { return L"\\\\?\\" + path; }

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
  return CreateFileW(extended(path).c_str(), READ_CONTROL,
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
  const DWORD attributes = GetFileAttributesW(extended(path).c_str());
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
  if (!CreateDirectoryW(extended(path).c_str(),
                        const_cast<SECURITY_ATTRIBUTES*>(&security.attributes))) {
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

// How long a terminated job is given to empty, and how often it is checked meanwhile.
constexpr DWORD kJobEmptyMs = 5000;
constexpr DWORD kJobPollMs = 10;

// Ends every process in a job and waits, for a bounded time, until none is left: terminating a
// job only starts ending its processes, which hold their working directories until they are gone.
void endJob(HANDLE job) {
  TerminateJobObject(job, 1);
  for (DWORD waited = 0; waited < kJobEmptyMs; waited += kJobPollMs) {
    JOBOBJECT_BASIC_ACCOUNTING_INFORMATION info{};
    if (!QueryInformationJobObject(job, JobObjectBasicAccountingInformation, &info, sizeof(info),
                                   nullptr) ||
        info.ActiveProcesses == 0)
      return;
    Sleep(kJobPollMs);
  }
}

// Waits for the owner to close the control channel, or to write anything on it, then asks the
// helper to stop.
DWORD WINAPI awaitStop(void* raw) {
  const auto stop = static_cast<HANDLE>(raw);
  const intptr_t control = _get_osfhandle(3);
  char buffer[64];
  DWORD count = 0;
  ReadFile(reinterpret_cast<HANDLE>(control), buffer, sizeof(buffer), &count, nullptr);
  SetEvent(stop);
  return 0;
}

// Runs a program as an owned process tree: it and everything it starts belong to a Job Object
// that kills them all when its last handle closes. Only this helper holds that handle, so the
// tree ends when the program exits, when the owner closes the control channel, when this helper
// is stopped, or when the owner process that started this helper exits. The program shares this
// helper's standard handles, working directory and environment. This helper exits with the
// program's exit code, or 1 when it was stopped, once nothing is left in the job.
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
  const intptr_t control = _get_osfhandle(3);
  if (control == -1 || control == -2)
    throw std::runtime_error("The control channel (file descriptor 3) is missing");
  Handle stop(CreateEventW(nullptr, TRUE, FALSE, nullptr));
  if (!stop.value) fail("Cannot create the stop event");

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

  // The control thread may stay blocked reading; exiting ends it with this helper.
  Handle controlThread(CreateThread(nullptr, 0, awaitStop, stop.value, 0, nullptr));
  if (!controlThread.value) {
    TerminateJobObject(job.value, 1);
    fail("Cannot watch the control channel");
  }
  const HANDLE waits[] = {process.value, owner.value, stop.value};
  const DWORD woke = WaitForMultipleObjects(3, waits, FALSE, INFINITE);
  DWORD code = 1;
  if (woke == WAIT_OBJECT_0 && !GetExitCodeProcess(process.value, &code)) code = 1;
  // The program has exited, or it was stopped, or its owner has gone: either way nothing it
  // started may outlive it, and the owner hears of the exit only once the tree is gone.
  endJob(job.value);
  return static_cast<int>(code);
}

// When a process was created, or 0 when it cannot be read.
unsigned long long creationTime(HANDLE process) {
  FILETIME created{}, exited{}, kernel{}, user{};
  if (!GetProcessTimes(process, &created, &exited, &kernel, &user)) return 0;
  return (static_cast<unsigned long long>(created.dwHighDateTime) << 32) | created.dwLowDateTime;
}

// Ends a process and every process it started. A child is a process whose recorded parent is a
// member of the tree and that was created after that parent: Windows keeps a parent's ID after
// the parent exits, so an older process with a reused parent ID belongs to someone else.
void stopTree(const std::wstring& text) {
  if (text.empty() || text.size() > 10 || text.find_first_not_of(L"0123456789") != std::wstring::npos)
    throw std::runtime_error("Invalid process ID");
  const unsigned long long number = std::stoull(text);
  if (number <= 4 || number > 0xFFFFFFFFull) throw std::runtime_error("Invalid process ID");
  const DWORD root = static_cast<DWORD>(number);
  constexpr DWORD access = PROCESS_TERMINATE | PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE;
  Handle first(OpenProcess(access, FALSE, root));
  if (!first.value) {
    if (GetLastError() == ERROR_INVALID_PARAMETER) return;  // Already gone.
    fail("Cannot open the process");
  }
  Handle snapshot(CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0));
  if (snapshot.value == INVALID_HANDLE_VALUE) fail("Cannot list processes");
  std::vector<PROCESSENTRY32W> entries;
  PROCESSENTRY32W entry{};
  entry.dwSize = sizeof(entry);
  for (BOOL more = Process32FirstW(snapshot.value, &entry); more;
       more = Process32NextW(snapshot.value, &entry))
    entries.push_back(entry);

  struct Member {
    DWORD pid;
    unsigned long long created;
    HANDLE handle;
  };
  std::vector<Member> tree{{root, creationTime(first.value), first.value}};
  first.value = nullptr;
  for (size_t next = 0; next < tree.size(); ++next) {
    for (const auto& candidate : entries) {
      if (candidate.th32ParentProcessID != tree[next].pid || candidate.th32ProcessID == root)
        continue;
      if (std::any_of(tree.begin(), tree.end(),
                      [&](const Member& member) { return member.pid == candidate.th32ProcessID; }))
        continue;
      HANDLE child = OpenProcess(access, FALSE, candidate.th32ProcessID);
      if (!child) continue;
      const unsigned long long created = creationTime(child);
      if (created == 0 || created < tree[next].created) {
        CloseHandle(child);
        continue;
      }
      tree.push_back({candidate.th32ProcessID, created, child});
    }
  }
  // The root first, so it cannot start more; each handle pins its process, so the IDs found
  // above still name the same processes here.
  for (const auto& member : tree) TerminateProcess(member.handle, 1);
  for (const auto& member : tree) {
    WaitForSingleObject(member.handle, kJobEmptyMs);
    CloseHandle(member.handle);
  }
}

// ---- pseudo-console terminal ------------------------------------------------------------------

constexpr short kMinCols = 2, kMaxCols = 500, kMinRows = 1, kMaxRows = 200;
constexpr DWORD kPoliteStopMs = 1500;
constexpr DWORD kOutputDrainMs = 2000;
// How long the control thread's pending read is given to end before the exit line is written,
// and how often its cancellation is repeated meanwhile.
constexpr DWORD kControlCancelMs = 2000;
constexpr DWORD kControlCancelStepMs = 10;

COORD terminalSize(long cols, long rows) {
  return {static_cast<short>(std::clamp<long>(cols, kMinCols, kMaxCols)),
          static_cast<short>(std::clamp<long>(rows, kMinRows, kMaxRows))};
}

long dimension(const wchar_t* text) {
  const std::wstring value(text);
  if (value.empty() || value.size() > 5 || value.find_first_not_of(L"0123456789") != std::wstring::npos)
    throw std::runtime_error("Invalid terminal size");
  return std::stol(value);
}

// Everything the terminal's threads share. Handles are owned by `pty` and outlive the threads.
struct Terminal {
  HANDLE input = nullptr;    // writes keystrokes into the pseudo-console
  HANDLE output = nullptr;   // reads what the pseudo-console renders
  HANDLE control = nullptr;  // the owner's control channel (fd 3)
  HPCON console = nullptr;
  HANDLE stop = nullptr;     // set when the owner asks to stop or goes away
  CRITICAL_SECTION resize{};
};

// Keystrokes: this helper's stdin, as the owner writes it, into the pseudo-console.
DWORD WINAPI pumpInput(void* raw) {
  auto& terminal = *static_cast<Terminal*>(raw);
  char buffer[16 * 1024];
  for (;;) {
    DWORD count = 0;
    if (!ReadFile(GetStdHandle(STD_INPUT_HANDLE), buffer, sizeof(buffer), &count, nullptr) || !count)
      return 0;
    DWORD written = 0;
    if (!WriteFile(terminal.input, buffer, count, &written, nullptr)) return 0;
  }
}

// Screen output: everything the pseudo-console renders, to this helper's stdout. It ends when
// the pseudo-console closes, after the last output has been delivered.
DWORD WINAPI pumpOutput(void* raw) {
  auto& terminal = *static_cast<Terminal*>(raw);
  char buffer[16 * 1024];
  const HANDLE out = GetStdHandle(STD_OUTPUT_HANDLE);
  for (;;) {
    DWORD count = 0;
    if (!ReadFile(terminal.output, buffer, sizeof(buffer), &count, nullptr) || !count) return 0;
    DWORD offset = 0;
    while (offset < count) {
      DWORD written = 0;
      if (!WriteFile(out, buffer + offset, count - offset, &written, nullptr) || !written) return 0;
      offset += written;
    }
  }
}

// `resize <cols> <rows>` exactly: two decimal numbers of at most five digits, nothing else.
bool parseResize(const std::string& line, long& cols, long& rows) {
  const std::string prefix = "resize ";
  if (line.compare(0, prefix.size(), prefix) != 0) return false;
  const size_t space = line.find(' ', prefix.size());
  if (space == std::string::npos) return false;
  const std::string first = line.substr(prefix.size(), space - prefix.size());
  const std::string second = line.substr(space + 1);
  for (const auto* part : {&first, &second})
    if (part->empty() || part->size() > 5 ||
        part->find_first_not_of("0123456789") != std::string::npos)
      return false;
  cols = std::stol(first);
  rows = std::stol(second);
  return true;
}

// Control lines from the owner: `resize <cols> <rows>` and `stop`. Anything malformed, too long,
// or the channel closing, stops the terminal: a lost owner must not leave a shell behind.
DWORD WINAPI readControl(void* raw) {
  auto& terminal = *static_cast<Terminal*>(raw);
  std::string pending;
  char buffer[512];
  for (;;) {
    DWORD count = 0;
    if (!ReadFile(terminal.control, buffer, sizeof(buffer), &count, nullptr) || !count) break;
    pending.append(buffer, count);
    if (pending.size() > 4096) break;
    for (size_t end; (end = pending.find('\n')) != std::string::npos;) {
      const std::string line = pending.substr(0, end);
      pending.erase(0, end + 1);
      long cols = 0, rows = 0;
      if (parseResize(line, cols, rows)) {
        EnterCriticalSection(&terminal.resize);
        if (terminal.console) ResizePseudoConsole(terminal.console, terminalSize(cols, rows));
        LeaveCriticalSection(&terminal.resize);
      } else {
        SetEvent(terminal.stop);
        return 0;
      }
    }
  }
  SetEvent(terminal.stop);
  return 0;
}

// Ends the control thread's pending read. File descriptor 3 is one synchronous pipe handle, and
// Windows runs synchronous I/O on a handle one operation at a time, so the exit line cannot be
// written while that thread still waits to read: a shell that exits by itself would never be
// reported. The read may not have started when it is first cancelled, so cancelling repeats
// until the thread ends, for a bounded time.
void endControlReader(HANDLE thread) {
  for (DWORD waited = 0; waited < kControlCancelMs; waited += kControlCancelStepMs) {
    CancelSynchronousIo(thread);
    if (WaitForSingleObject(thread, kControlCancelStepMs) == WAIT_OBJECT_0) return;
  }
}

void controlLine(HANDLE control, const std::string& line) {
  size_t offset = 0;
  while (offset < line.size()) {
    DWORD written = 0;
    if (!WriteFile(control, line.data() + offset, static_cast<DWORD>(line.size() - offset),
                   &written, nullptr) ||
        !written)
      return;
    offset += written;
  }
}

// Runs <shell> on a pseudo-console sized <cols> x <rows>, speaking the same protocol as the POSIX
// helper (native/posix/code60-pty.c): stdin is typed into the terminal, stdout carries what it
// renders, and file descriptor 3 carries control lines. The shell and everything it starts
// belong to a kill-on-close Job Object, so nothing outlives the terminal.
int pty(int argc, wchar_t** argv) {
  if (argc < 5) throw std::runtime_error("Invalid terminal launch");
  const COORD size = terminalSize(dimension(argv[2]), dimension(argv[3]));
  const intptr_t controlHandle = _get_osfhandle(3);
  if (controlHandle == -1 || controlHandle == -2)
    throw std::runtime_error("The control channel (file descriptor 3) is missing");
  Terminal terminal;
  terminal.control = reinterpret_cast<HANDLE>(controlHandle);
  InitializeCriticalSection(&terminal.resize);
  Handle stop(CreateEventW(nullptr, TRUE, FALSE, nullptr));
  if (!stop.value) fail("Cannot create the stop event");
  terminal.stop = stop.value;

  HANDLE consoleInRead = nullptr, inputWrite = nullptr, outputRead = nullptr, consoleOutWrite = nullptr;
  if (!CreatePipe(&consoleInRead, &inputWrite, nullptr, 0) ||
      !CreatePipe(&outputRead, &consoleOutWrite, nullptr, 0))
    fail("Cannot create the terminal's pipes");
  Handle inputRead(consoleInRead), input(inputWrite), output(outputRead), outputWrite(consoleOutWrite);
  terminal.input = input.value;
  terminal.output = output.value;
  if (FAILED(CreatePseudoConsole(size, inputRead.value, outputWrite.value, 0, &terminal.console)))
    throw std::runtime_error("Cannot create the pseudo-console");
  // The pseudo-console holds its own ends now; keeping ours would stop output from ever ending.
  CloseHandle(inputRead.value);
  inputRead.value = INVALID_HANDLE_VALUE;
  CloseHandle(outputWrite.value);
  outputWrite.value = INVALID_HANDLE_VALUE;

  Handle job(CreateJobObjectW(nullptr, nullptr));
  if (!job.value) fail("Cannot create the terminal's job");
  JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits{};
  limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
  if (!SetInformationJobObject(job.value, JobObjectExtendedLimitInformation, &limits,
                               sizeof(limits)))
    fail("Cannot configure the terminal's job");

  std::wstring command;
  for (int i = 4; i < argc; ++i) {
    if (i != 4) command += L' ';
    command += quote(argv[i]);
  }
  SIZE_T attributeSize = 0;
  InitializeProcThreadAttributeList(nullptr, 1, 0, &attributeSize);
  std::vector<BYTE> attributeBuffer(attributeSize);
  const auto attributes = reinterpret_cast<LPPROC_THREAD_ATTRIBUTE_LIST>(attributeBuffer.data());
  if (!InitializeProcThreadAttributeList(attributes, 1, 0, &attributeSize) ||
      !UpdateProcThreadAttribute(attributes, 0, PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE,
                                 terminal.console, sizeof(terminal.console), nullptr, nullptr))
    fail("Cannot attach the pseudo-console");
  STARTUPINFOEXW startup{};
  startup.StartupInfo.cb = sizeof(startup);
  // This helper's own standard handles are the owner's pipes. Without null standard handles the
  // shell would be given their values and read its keystrokes from them instead of the
  // pseudo-console.
  startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
  startup.lpAttributeList = attributes;
  PROCESS_INFORMATION child{};
  // No handles are inherited: the shell's console is the pseudo-console, nothing of the helper's.
  const BOOL created = CreateProcessW(
      argv[4], command.data(), nullptr, nullptr, FALSE,
      CREATE_SUSPENDED | EXTENDED_STARTUPINFO_PRESENT | CREATE_UNICODE_ENVIRONMENT, nullptr,
      nullptr, &startup.StartupInfo, &child);
  const DWORD createError = GetLastError();
  DeleteProcThreadAttributeList(attributes);
  if (!created) {
    ClosePseudoConsole(terminal.console);
    fail("Cannot start the shell", createError);
  }
  Handle process(child.hProcess), thread(child.hThread);
  if (!AssignProcessToJobObject(job.value, process.value)) {
    TerminateProcess(process.value, 1);
    ClosePseudoConsole(terminal.console);
    fail("Cannot place the shell in its job");
  }
  ResumeThread(thread.value);
  controlLine(terminal.control, "{\"version\":1,\"pid\":" + std::to_string(child.dwProcessId) + "}\n");

  Handle outputThread(CreateThread(nullptr, 0, pumpOutput, &terminal, 0, nullptr));
  Handle inputThread(CreateThread(nullptr, 0, pumpInput, &terminal, 0, nullptr));
  Handle controlThread(CreateThread(nullptr, 0, readControl, &terminal, 0, nullptr));
  if (!outputThread.value || !inputThread.value || !controlThread.value) {
    TerminateJobObject(job.value, 1);
    fail("Cannot start the terminal's threads");
  }

  const HANDLE waits[] = {process.value, terminal.stop};
  if (WaitForMultipleObjects(2, waits, FALSE, INFINITE) == WAIT_OBJECT_0 + 1) {
    // Asked to stop: closing the pseudo-console sends the shell a close event, as closing a
    // console window would; whatever has not ended when the grace period is over is ended.
    EnterCriticalSection(&terminal.resize);
    ClosePseudoConsole(terminal.console);
    terminal.console = nullptr;
    LeaveCriticalSection(&terminal.resize);
    if (WaitForSingleObject(process.value, kPoliteStopMs) != WAIT_OBJECT_0)
      TerminateJobObject(job.value, 1);
    WaitForSingleObject(process.value, INFINITE);
  }
  DWORD code = 1;
  if (!GetExitCodeProcess(process.value, &code)) code = 1;
  // Nothing the shell started may outlive it, and the exit is reported only once they are gone.
  endJob(job.value);
  // Closing the pseudo-console delivers its last output and then ends it.
  EnterCriticalSection(&terminal.resize);
  if (terminal.console) ClosePseudoConsole(terminal.console);
  terminal.console = nullptr;
  LeaveCriticalSection(&terminal.resize);
  WaitForSingleObject(outputThread.value, kOutputDrainMs);
  FlushFileBuffers(GetStdHandle(STD_OUTPUT_HANDLE));
  endControlReader(controlThread.value);
  controlLine(terminal.control,
              "{\"stopped\":true,\"exit\":" + std::to_string(code) + ",\"signal\":null}\n");
  // The input thread may still be blocked reading; leaving ends it with us.
  ExitProcess(0);
}

// Open and Open with. The shell's association handlers are the system's record of which
// installed programs open a file type; a folder opens in File Explorer.

struct Com {
  Com() {
    if (FAILED(CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE)))
      throw std::runtime_error("Cannot start COM");
  }
  ~Com() { CoUninitialize(); }
  Com(const Com&) = delete;
  Com& operator=(const Com&) = delete;
};

template <typename T>
struct Ref {
  T* value = nullptr;
  Ref() = default;
  ~Ref() {
    if (value) value->Release();
  }
  Ref(const Ref&) = delete;
  Ref& operator=(const Ref&) = delete;
  T** put() { return &value; }
  T* operator->() const { return value; }
};

struct TaskText {
  wchar_t* value = nullptr;
  TaskText() = default;
  ~TaskText() { CoTaskMemFree(value); }
  TaskText(const TaskText&) = delete;
  TaskText& operator=(const TaskText&) = delete;
};

void checked(HRESULT result, const char* operation) {
  if (FAILED(result)) fail(operation, static_cast<DWORD>(result));
}

std::string utf8(const std::wstring& text) {
  if (text.empty()) return {};
  const int length = static_cast<int>(text.size());
  const int size = WideCharToMultiByte(CP_UTF8, 0, text.data(), length, nullptr, 0, nullptr, nullptr);
  if (size <= 0) fail("Cannot convert text");
  std::string result(static_cast<size_t>(size), '\0');
  if (WideCharToMultiByte(CP_UTF8, 0, text.data(), length, result.data(), size, nullptr, nullptr) !=
      size)
    fail("Cannot convert text");
  return result;
}

std::string jsonString(const std::wstring& text) {
  std::string result = "\"";
  for (const char character : utf8(text)) {
    const auto code = static_cast<unsigned char>(character);
    if (character == '"' || character == '\\') {
      result += '\\';
      result += character;
    } else if (code < 0x20) {
      char escaped[8];
      std::snprintf(escaped, sizeof(escaped), "\\u%04x", static_cast<unsigned>(code));
      result += escaped;
    } else {
      result += character;
    }
  }
  return result + "\"";
}

bool sameText(const std::wstring& a, const std::wstring& b) {
  return CompareStringOrdinal(a.c_str(), static_cast<int>(a.size()), b.c_str(),
                              static_cast<int>(b.size()), TRUE) == CSTR_EQUAL;
}

// Whether the item is a folder; a missing item fails with its Windows error (2 or 3).
bool isFolder(const std::wstring& path) {
  const DWORD attributes = GetFileAttributesW(extended(path).c_str());
  if (attributes == INVALID_FILE_ATTRIBUTES) fail("Cannot find the item");
  return (attributes & FILE_ATTRIBUTE_DIRECTORY) != 0;
}

std::wstring explorerPath() {
  wchar_t directory[MAX_PATH];
  const UINT length = GetWindowsDirectoryW(directory, MAX_PATH);
  if (!length || length >= MAX_PATH) fail("Cannot find File Explorer");
  return std::wstring(directory, length) + L"\\explorer.exe";
}

struct Handler {
  std::wstring id;
  std::wstring name;
};

// The handlers registered for a file's type: recommended ones to list, or all to open with.
std::vector<Handler> handlers(const std::wstring& path, ASSOC_FILTER filter,
                              std::vector<std::unique_ptr<Ref<IAssocHandler>>>* keep) {
  std::vector<Handler> found;
  const wchar_t* extension = PathFindExtensionW(path.c_str());
  if (!extension || !*extension) return found;
  Ref<IEnumAssocHandlers> list;
  if (FAILED(SHAssocEnumHandlers(extension, filter, list.put())) || !list.value) return found;
  for (size_t count = 0; count < 256; ++count) {
    IAssocHandler* raw = nullptr;
    ULONG fetched = 0;
    if (list->Next(1, &raw, &fetched) != S_OK || fetched != 1 || !raw) break;
    auto handler = std::make_unique<Ref<IAssocHandler>>();
    handler->value = raw;
    TaskText id, name;
    if (FAILED((*handler)->GetName(&id.value)) || !id.value ||
        FAILED((*handler)->GetUIName(&name.value)) || !name.value)
      continue;
    found.push_back({id.value, name.value});
    if (keep) keep->push_back(std::move(handler));
  }
  return found;
}

// Prints {"apps":[{"id":"...","name":"..."}],"defaultApp":"..."|null} for one item.
void openWithApps(const std::wstring& input) {
  const std::wstring path = localPath(input);
  std::vector<Handler> apps;
  std::wstring fallback;
  if (isFolder(path)) {
    fallback = explorerPath();
    apps.push_back({fallback, L"File Explorer"});
  } else {
    apps = handlers(path, ASSOC_FILTER_RECOMMENDED, nullptr);
    const wchar_t* extension = PathFindExtensionW(path.c_str());
    wchar_t executable[MAX_PATH];
    DWORD size = MAX_PATH;
    if (extension && *extension &&
        SUCCEEDED(AssocQueryStringW(ASSOCF_INIT_IGNOREUNKNOWN | ASSOCF_NOTRUNCATE,
                                    ASSOCSTR_EXECUTABLE, extension, nullptr, executable, &size))) {
      for (const Handler& app : apps)
        if (sameText(app.id, executable)) fallback = app.id;
    }
  }
  std::string output = "{\"apps\":[";
  for (size_t i = 0; i < apps.size() && i < 64; ++i) {
    if (i) output += ',';
    output += "{\"id\":" + jsonString(apps[i].id) + ",\"name\":" + jsonString(apps[i].name) + "}";
  }
  output += "],\"defaultApp\":" + (fallback.empty() ? std::string("null") : jsonString(fallback));
  write(GetStdHandle(STD_OUTPUT_HANDLE), output + "}\n");
}

// Opens the item with the shell's default verb, as a double-click in File Explorer does.
void openDefault(const std::wstring& input) {
  const std::wstring path = localPath(input);
  isFolder(path);
  SHELLEXECUTEINFOW info{};
  info.cbSize = sizeof(info);
  info.fMask = SEE_MASK_NOASYNC | SEE_MASK_FLAG_NO_UI;
  info.lpFile = path.c_str();
  info.nShow = SW_SHOWNORMAL;
  if (!ShellExecuteExW(&info)) fail("The default app could not open the item");
}

// Opens the item through the registered handler whose name is <app>.
void openWith(const std::wstring& input, const std::wstring& app) {
  const std::wstring path = localPath(input);
  if (isFolder(path)) {
    if (!sameText(app, explorerPath()))
      throw std::runtime_error("This app is not registered to open folders");
    openDefault(path);
    return;
  }
  std::vector<std::unique_ptr<Ref<IAssocHandler>>> kept;
  const std::vector<Handler> found = handlers(path, ASSOC_FILTER_NONE, &kept);
  for (size_t i = 0; i < found.size() && i < kept.size(); ++i) {
    if (!sameText(found[i].id, app)) continue;
    Ref<IShellItem> item;
    checked(SHCreateItemFromParsingName(path.c_str(), nullptr, IID_PPV_ARGS(item.put())),
            "Cannot find the item");
    Ref<IDataObject> data;
    checked(item->BindToHandler(nullptr, BHID_DataObject, IID_PPV_ARGS(data.put())),
            "Cannot prepare the item");
    checked((*kept[i])->Invoke(data.value), "The app could not open the item");
    return;
  }
  throw std::runtime_error("This app is not registered to open the item");
}

// Shows the system's Open With dialog, which opens the item in the program the person picks.
// Prints "opened" or "cancelled". It never changes which program opens the type by default.
void openWithOther(const std::wstring& input) {
  const std::wstring path = localPath(input);
  if (isFolder(path)) throw std::runtime_error("Other apps are offered for files only");
  OPENASINFO info{};
  info.pcszFile = path.c_str();
  info.oaifInFlags = OAIF_EXEC | OAIF_HIDE_REGISTRATION;
  const HRESULT result = SHOpenWithDialog(nullptr, &info);
  if (result == HRESULT_FROM_WIN32(ERROR_CANCELLED)) {
    write(GetStdHandle(STD_OUTPUT_HANDLE), "\"cancelled\"\n");
    return;
  }
  checked(result, "The chosen app could not open the item");
  write(GetStdHandle(STD_OUTPUT_HANDLE), "\"opened\"\n");
}

}  // namespace

int wmain(int argc, wchar_t** argv) {
  try {
    if (argc < 2) throw std::runtime_error("Missing operation");
    const std::wstring operation(argv[1]);
    if (operation == L"run") return run(argc, argv);
    if (operation == L"pty") return pty(argc, argv);
    if (operation == L"inspect" && argc == 3) {
      inspect(argv[2]);
    } else if (operation == L"identity" && argc == 3) {
      identity(argv[2]);
    } else if (operation == L"open-with-apps" && argc == 3) {
      const Com com;
      openWithApps(argv[2]);
    } else if (operation == L"open-with" && argc == 4) {
      const Com com;
      openWith(argv[2], argv[3]);
    } else if (operation == L"open-with-other" && argc == 3) {
      const Com com;
      openWithOther(argv[2]);
    } else if (operation == L"open-default" && argc == 3) {
      const Com com;
      openDefault(argv[2]);
    } else if (operation == L"stop-tree" && argc == 3) {
      stopTree(argv[2]);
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
