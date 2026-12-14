// Developer-only synthetic Windows storage spike. Not linked to the application.
// Experimental handle-relative ancestor validation; NOT production acceptance.
// Power-loss recovery and multi-user acceptance are NOT implemented.
// Never pass an existing credential directory to this tool.
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <winternl.h>
#include <aclapi.h>
#include <sddl.h>
#include <wincrypt.h>
#include <cstdio>
#include <cstddef>
#include <cstring>
#include <string>
#include <vector>
#include <stdexcept>
#include <utility>

struct Handle {
  HANDLE h = INVALID_HANDLE_VALUE;
  Handle() = default;
  explicit Handle(HANDLE value) : h(value) {}
  ~Handle() { if (h != INVALID_HANDLE_VALUE && h != nullptr) CloseHandle(h); }
  Handle(const Handle&) = delete;
  Handle& operator=(const Handle&) = delete;
  Handle(Handle&& other) noexcept : h(std::exchange(other.h, INVALID_HANDLE_VALUE)) {}
};
struct Local {
  void* p = nullptr;
  ~Local() { if (p) LocalFree(p); }
};
static unsigned decrypts = 0, revokes = 0;
static bool replacing = false;
static void need(bool ok, const char* category) { if (!ok) throw std::runtime_error(category); }
static bool missing(NTSTATUS status) { return status == static_cast<NTSTATUS>(0xC0000034L); }

class Boundary {
  std::vector<BYTE> tokenUser;
  std::vector<Handle> ancestors;
  PSID sid = nullptr;
  Local descriptor;
  using NtOpen = NTSTATUS(NTAPI*)(PHANDLE, ACCESS_MASK, POBJECT_ATTRIBUTES, PIO_STATUS_BLOCK,
    PLARGE_INTEGER, ULONG, ULONG, ULONG, ULONG, PVOID, ULONG);
  NtOpen nt = nullptr;
  using NtSet = NTSTATUS(NTAPI*)(HANDLE, PIO_STATUS_BLOCK, PVOID, ULONG, FILE_INFORMATION_CLASS);
  NtSet ntSet = nullptr;
public:
  Boundary() {
    HANDLE raw = nullptr;
    // Reject impersonation rather than accidentally mixing DPAPI/token owners.
    if (OpenThreadToken(GetCurrentThread(), TOKEN_QUERY, TRUE, &raw)) {
      CloseHandle(raw); need(false, "impersonation-refused");
    }
    need(GetLastError() == ERROR_NO_TOKEN, "token-unavailable");
    need(OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &raw) != 0, "token-unavailable");
    Handle token(raw); DWORD size = 0;
    GetTokenInformation(token.h, TokenUser, nullptr, 0, &size);
    need(size > 0 && size < 65536, "token-unavailable"); tokenUser.resize(size);
    need(GetTokenInformation(token.h, TokenUser, tokenUser.data(), size, &size) != 0, "token-unavailable");
    sid = reinterpret_cast<TOKEN_USER*>(tokenUser.data())->User.Sid;
    Local text; need(ConvertSidToStringSidW(sid, reinterpret_cast<LPWSTR*>(&text.p)) != 0, "token-unavailable");
    const std::wstring owner = static_cast<wchar_t*>(text.p);
    const std::wstring sddl = L"O:" + owner + L"D:P(A;;FA;;;" + owner + L")";
    need(ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl.c_str(), SDDL_REVISION_1,
      reinterpret_cast<PSECURITY_DESCRIPTOR*>(&descriptor.p), nullptr) != 0, "descriptor-failed");
    nt = reinterpret_cast<NtOpen>(GetProcAddress(GetModuleHandleW(L"ntdll.dll"), "NtCreateFile"));
    ntSet = reinterpret_cast<NtSet>(GetProcAddress(GetModuleHandleW(L"ntdll.dll"), "NtSetInformationFile"));
    need(nt != nullptr && ntSet != nullptr, "native-api-unavailable");
  }
  void validate(HANDLE handle, bool directory) {
    BY_HANDLE_FILE_INFORMATION info{};
    need(GetFileInformationByHandle(handle, &info) != 0, "identity-unavailable");
    need(!(info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT), "reparse-refused");
    need(!!(info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) == directory, "type-refused");
    if (!directory) need(info.nNumberOfLinks == 1, "hardlink-refused");
    PSID owner = nullptr; PACL acl = nullptr; Local security;
    need(GetSecurityInfo(handle, SE_FILE_OBJECT, OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
      &owner, nullptr, &acl, nullptr, reinterpret_cast<PSECURITY_DESCRIPTOR*>(&security.p)) == ERROR_SUCCESS, "acl-unavailable");
    SECURITY_DESCRIPTOR_CONTROL control{}; DWORD revision = 0;
    need(GetSecurityDescriptorControl(security.p, &control, &revision) != 0, "acl-unavailable");
    need(owner && EqualSid(owner, sid) && acl && (control & SE_DACL_PROTECTED) && acl->AceCount == 1, "acl-refused");
    void* rawAce = nullptr; need(GetAce(acl, 0, &rawAce) != 0, "acl-refused");
    const auto ace = static_cast<ACCESS_ALLOWED_ACE*>(rawAce);
    need(ace->Header.AceType == ACCESS_ALLOWED_ACE_TYPE && ace->Header.AceFlags == 0 &&
      ace->Mask == FILE_ALL_ACCESS && EqualSid(&ace->SidStart, sid), "acl-refused");
  }
  bool trusted(PSID value) {
    if (EqualSid(value, sid) || IsWellKnownSid(value, WinLocalSystemSid) || IsWellKnownSid(value, WinBuiltinAdministratorsSid)) return true;
    // Windows volume root is commonly owned by TrustedInstaller. This fixed OS
    // service SID is trusted explicitly, never by a caller-provided account name.
    Local installer;
    need(ConvertStringSidToSidW(L"S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464", &installer.p) != 0, "acl-unavailable");
    return EqualSid(value, installer.p) != 0;
  }
  DWORD directoryIdentity(HANDLE h) {
    BY_HANDLE_FILE_INFORMATION info{};
    need(GetFileInformationByHandle(h, &info) != 0, "identity-unavailable");
    need(!(info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT), "reparse-refused");
    need((info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) != 0, "type-refused");
    wchar_t filesystem[32]{};
    need(GetVolumeInformationByHandleW(h, nullptr, 0, nullptr, nullptr, nullptr, filesystem, 32) != 0 &&
      wcscmp(filesystem, L"NTFS") == 0, "volume-refused");
    return info.dwVolumeSerialNumber;
  }
  void validateAncestor(HANDLE h) {
    PSID owner = nullptr; PACL acl = nullptr; Local security;
    need(GetSecurityInfo(h, SE_FILE_OBJECT, OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
      &owner, nullptr, &acl, nullptr, reinterpret_cast<PSECURITY_DESCRIPTOR*>(&security.p)) == ERROR_SUCCESS, "acl-unavailable");
    need(owner && IsValidSid(owner) && trusted(owner) && acl && IsValidAcl(acl), "ancestor-acl-refused");
    // Sibling creation is not replacement of a pinned, existing descendant.
    // Delete-child, owner/DACL mutation, directory deletion and write-attribute
    // grants to any untrusted principal are refused, including inherited grants.
    const ACCESS_MASK dangerous = DELETE | WRITE_DAC | WRITE_OWNER | FILE_DELETE_CHILD |
      FILE_WRITE_ATTRIBUTES | FILE_WRITE_EA | GENERIC_WRITE | GENERIC_ALL | MAXIMUM_ALLOWED;
    for (DWORD i = 0; i < acl->AceCount; i++) {
      void* raw = nullptr; need(GetAce(acl, i, &raw) != 0, "ancestor-acl-refused");
      const auto header = static_cast<ACE_HEADER*>(raw);
      need(header->AceType == ACCESS_ALLOWED_ACE_TYPE || header->AceType == ACCESS_DENIED_ACE_TYPE, "ancestor-acl-refused");
      const auto ace = static_cast<ACCESS_ALLOWED_ACE*>(raw);
      need(header->AceSize >= sizeof(ACCESS_ALLOWED_ACE) && IsValidSid(&ace->SidStart), "ancestor-acl-refused");
      if (header->AceType == ACCESS_ALLOWED_ACE_TYPE && !(header->AceFlags & INHERIT_ONLY_ACE) && (ace->Mask & dangerous))
        need(trusted(&ace->SidStart), "ancestor-acl-refused");
    }
  }
  Handle directory(HANDLE parent, const std::wstring& name, bool create, bool final) {
    UNICODE_STRING unicode{}; unicode.Buffer = const_cast<PWSTR>(name.c_str());
    unicode.Length = static_cast<USHORT>(name.size() * sizeof(wchar_t)); unicode.MaximumLength = unicode.Length;
    OBJECT_ATTRIBUTES attributes{}; attributes.Length = sizeof(attributes); attributes.RootDirectory = parent;
    attributes.ObjectName = &unicode; attributes.Attributes = 0x40 | 0x1000;
    attributes.SecurityDescriptor = create ? descriptor.p : nullptr;
    IO_STATUS_BLOCK io{}; HANDLE raw = INVALID_HANDLE_VALUE;
    const ACCESS_MASK access = FILE_TRAVERSE | READ_CONTROL | FILE_READ_ATTRIBUTES | SYNCHRONIZE |
      (final ? FILE_LIST_DIRECTORY | FILE_ADD_FILE : 0);
    const NTSTATUS status = nt(&raw, access, &attributes, &io, nullptr, FILE_ATTRIBUTE_DIRECTORY,
      FILE_SHARE_READ | FILE_SHARE_WRITE, create ? 2 : 1, 0x1 | 0x20 | 0x200000, nullptr, 0);
    if (status < 0) {
      if (status == static_cast<NTSTATUS>(0xC000050BL) || status == static_cast<NTSTATUS>(0x8000002DL)) need(false, "reparse-refused");
      need(false, "directory-open-refused");
    }
    return Handle(raw);
  }
  Handle root(const std::wstring& path, bool provision) {
    need(path.size() > 3 && path.size() < 240 && ((path[0] >= L'A' && path[0] <= L'Z') || (path[0] >= L'a' && path[0] <= L'z')) &&
      path[1] == L':' && path[2] == L'\\' && path.find(L"job-monitor-native-spike-") != std::wstring::npos, "fixture-path-refused");
    std::vector<std::wstring> components;
    for (size_t offset = 3; offset < path.size();) {
      const size_t end = path.find(L'\\', offset);
      const std::wstring name = path.substr(offset, end == std::wstring::npos ? end : end - offset);
      need(!name.empty() && name.size() <= 100 && name != L"." && name != L".." && name.back() != L'.' && name.back() != L' ' &&
        name.find_first_of(L"/:*?\"<>|") == std::wstring::npos, "component-refused");
      for (const wchar_t c : name) need(c >= 32, "component-refused");
      components.push_back(name); if (end == std::wstring::npos) break;
      offset = end + 1; need(offset < path.size(), "component-refused");
    }
    need(!components.empty(), "component-refused");
    const std::wstring drive = path.substr(0, 3); wchar_t volume[MAX_PATH]{};
    need(GetDriveTypeW(drive.c_str()) == DRIVE_FIXED && GetVolumeNameForVolumeMountPointW(drive.c_str(), volume, MAX_PATH), "volume-refused");
    const std::wstring device = path.substr(0, 2); wchar_t mapping[512]{};
    need(QueryDosDeviceW(device.c_str(), mapping, 512) && wcsncmp(mapping, L"\\Device\\HarddiskVolume", 22) == 0, "volume-refused");
    Handle anchor(CreateFileW(volume, FILE_TRAVERSE | READ_CONTROL | FILE_READ_ATTRIBUTES | SYNCHRONIZE,
      FILE_SHARE_READ | FILE_SHARE_WRITE, nullptr, OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, nullptr));
    need(anchor.h != INVALID_HANDLE_VALUE, "volume-open-refused");
    const DWORD serial = directoryIdentity(anchor.h); validateAncestor(anchor.h); ancestors.push_back(std::move(anchor));
    for (size_t i = 0; i < components.size(); i++) {
      const bool final = i + 1 == components.size();
      auto opened = directory(ancestors.back().h, components[i], final && provision, final);
      need(directoryIdentity(opened.h) == serial, "volume-refused");
      if (final) { validate(opened.h, true); return opened; }
      validateAncestor(opened.h); ancestors.push_back(std::move(opened));
    }
    need(false, "root-open-refused"); return Handle();
  }
  void validateAncestors() {
    for (const auto& ancestor : ancestors) { directoryIdentity(ancestor.h); validateAncestor(ancestor.h); }
  }
  Handle leaf(HANDLE parent, const std::wstring& name, bool create, bool allowMissing = false, bool exclusive = false, bool inspect = false) {
    validateAncestors(); validate(parent, true);
    need(!name.empty() && name.size() < 64 && name.find_first_not_of(L"abcdefghijklmnopqrstuvwxyz-0123456789.") == std::wstring::npos &&
      name != L"." && name != L".." && name.back() != L'.', "component-refused");
    UNICODE_STRING unicode{}; unicode.Buffer = const_cast<PWSTR>(name.c_str());
    unicode.Length = static_cast<USHORT>(name.size() * sizeof(wchar_t)); unicode.MaximumLength = unicode.Length;
    OBJECT_ATTRIBUTES attributes{}; attributes.Length = sizeof(attributes); attributes.RootDirectory = parent;
    attributes.ObjectName = &unicode; attributes.Attributes = 0x40 | 0x1000; // CASE_INSENSITIVE | DONT_REPARSE
    attributes.SecurityDescriptor = create ? descriptor.p : nullptr;
    IO_STATUS_BLOCK io{}; HANDLE raw = INVALID_HANDLE_VALUE;
    // FILE_CREATE / FILE_OPEN, NON_DIRECTORY | SYNCHRONOUS_NONALERT | OPEN_REPARSE.
    const ACCESS_MASK access = inspect ? FILE_READ_ATTRIBUTES | READ_CONTROL | SYNCHRONIZE : GENERIC_READ | GENERIC_WRITE | DELETE | READ_CONTROL | SYNCHRONIZE;
    const ULONG sharing = exclusive ? 0 : FILE_SHARE_READ | FILE_SHARE_DELETE | (inspect ? FILE_SHARE_WRITE : 0);
    const NTSTATUS status = nt(&raw, access,
      &attributes, &io, nullptr, FILE_ATTRIBUTE_NORMAL, sharing,
      create ? 2 : 1, 0x40 | 0x20 | 0x00200000, nullptr, 0);
    if (status < 0) {
      if (allowMissing && missing(status)) return Handle();
      if (status == static_cast<NTSTATUS>(0xC0000043L)) need(false, "lock-or-sharing-refused");
      need(false, "relative-open-refused");
    }
    Handle h(raw); validate(h.h, false); return h;
  }
  Handle lock(HANDLE parent) {
    // Never unlink/recreate a lock. Existing unsafe/foreign lock is refused.
    auto existing = leaf(parent, L"lock.bin", false, true, true);
    if (existing.h != INVALID_HANDLE_VALUE) return existing;
    return leaf(parent, L"lock.bin", true, false, true);
  }
  bool exists(HANDLE parent, const wchar_t* name) {
    auto h = leaf(parent, name, false, true); return h.h != INVALID_HANDLE_VALUE;
  }
  void write(HANDLE h, const std::vector<BYTE>& bytes) {
    need(!bytes.empty() && bytes.size() <= 8192, "size-refused"); DWORD written = 0;
    need(WriteFile(h, bytes.data(), static_cast<DWORD>(bytes.size()), &written, nullptr) && written == bytes.size(), "write-failed");
    need(FlushFileBuffers(h) != 0, "flush-failed"); validate(h, false);
  }
  std::string read(HANDLE h) {
    validate(h, false); LARGE_INTEGER size{};
    need(GetFileSizeEx(h, &size) && size.QuadPart > 0 && size.QuadPart <= 8192, "size-refused");
    std::vector<BYTE> bytes(static_cast<size_t>(size.QuadPart)); DWORD count = 0;
    need(ReadFile(h, bytes.data(), static_cast<DWORD>(bytes.size()), &count, nullptr) && count == bytes.size(), "read-failed");
    DATA_BLOB input{count, bytes.data()}, output{}; decrypts++;
    need(CryptUnprotectData(&input, nullptr, nullptr, nullptr, nullptr, CRYPTPROTECT_UI_FORBIDDEN, &output) != 0, "decrypt-failed");
    Local allocation; allocation.p = output.pbData;
    const std::string plain(reinterpret_cast<char*>(output.pbData), output.cbData);
    SecureZeroMemory(output.pbData, output.cbData);
    need(plain == "synthetic-state-v1:0" || plain == "synthetic-state-v1:1", "state-refused");
    return plain;
  }
  std::vector<BYTE> encrypt(const std::string& plain) {
    DATA_BLOB input{static_cast<DWORD>(plain.size()), reinterpret_cast<BYTE*>(const_cast<char*>(plain.data()))}, output{};
    need(CryptProtectData(&input, nullptr, nullptr, nullptr, nullptr, CRYPTPROTECT_UI_FORBIDDEN, &output) != 0, "encrypt-failed");
    Local allocation; allocation.p = output.pbData;
    return std::vector<BYTE>(output.pbData, output.pbData + output.cbData);
  }
  void replace(HANDLE parent, HANDLE source) {
    validateAncestors(); validate(parent, true);
    const std::wstring name = L"state.bin";
    // Native FILE_RENAME_INFORMATION ABI, not the Win32 FILE_RENAME_INFO wrapper.
    struct RenameInformation { BOOLEAN ReplaceIfExists; HANDLE RootDirectory; ULONG FileNameLength; WCHAR FileName[1]; };
    std::vector<BYTE> buffer(sizeof(RenameInformation) + name.size() * sizeof(wchar_t));
    auto rename = reinterpret_cast<RenameInformation*>(buffer.data());
    rename->ReplaceIfExists = TRUE; rename->RootDirectory = parent;
    rename->FileNameLength = static_cast<DWORD>(name.size() * sizeof(wchar_t));
    memcpy(rename->FileName, name.data(), rename->FileNameLength);
    replacing = true;
    IO_STATUS_BLOCK io{};
    const NTSTATUS status = ntSet(source, &io, rename, static_cast<ULONG>(buffer.size()), static_cast<FILE_INFORMATION_CLASS>(10));
    need(status >= 0, "replacement-unconfirmed");
    need(FlushFileBuffers(source) != 0, "replacement-unconfirmed"); validate(source, false);
    auto saved = leaf(parent, name, false, false, false, true); BY_HANDLE_FILE_INFORMATION a{}, b{};
    need(GetFileInformationByHandle(source, &a) && GetFileInformationByHandle(saved.h, &b) &&
      a.dwVolumeSerialNumber == b.dwVolumeSerialNumber && a.nFileIndexHigh == b.nFileIndexHigh && a.nFileIndexLow == b.nFileIndexLow,
      "replacement-unconfirmed");
  }
};

int wmain(int argc, wchar_t** argv) {
  const char* status = "blocked"; const char* reason = "arguments-refused";
  try {
    need(argc >= 3 && argc <= 4, "arguments-refused");
    const std::wstring action = argv[1], path = argv[2], fault = argc == 4 ? argv[3] : L"";
    need(action == L"init" || action == L"read" || action == L"commit" || action == L"disconnect" || action == L"hold" ||
      action == L"hold-fence" || action == L"hold-pending" || action == L"pause-commit", "arguments-refused");
    Boundary boundary; auto root = boundary.root(path, action == L"init");
    const bool disconnecting = action == L"disconnect" || action == L"hold-fence";
    if (disconnecting) {
      // Persist control fence independently before contending for credential lock.
      if (!boundary.exists(root.h, L"fence.bin")) {
        auto fence = boundary.leaf(root.h, L"fence.bin", true);
        boundary.write(fence.h, std::vector<BYTE>{'f', 'e', 'n', 'c', 'e'});
      }
      if (action == L"hold-fence") { printf("{\"status\":\"fenced\"}\n"); fflush(stdout); Sleep(15000); }
    }
    auto lock = boundary.lock(root.h);
    if (action == L"hold") {
      printf("{\"status\":\"locked\"}\n"); fflush(stdout); Sleep(15000);
      status = "completed"; reason = "lock-released";
    } else if (action == L"init") {
      auto state = boundary.leaf(root.h, L"state.bin", true);
      boundary.write(state.h, boundary.encrypt("synthetic-state-v1:0")); status = "committed"; reason = "synthetic-only";
    } else if (disconnecting) {
      if (fault == L"after-fence" || boundary.exists(root.h, L"pending.bin")) { status = "recovery-required"; reason = "remote-not-attempted"; }
      else { revokes++; status = fault == L"cleanup" ? "recovery-required" : "committed"; reason = "mock-remote-confirmed"; }
    } else {
      need(!boundary.exists(root.h, L"fence.bin"), "disconnect-intent");
      need(!boundary.exists(root.h, L"pending.bin"), "recovery-required");
      auto state = boundary.leaf(root.h, L"state.bin", false);
      const auto previous = boundary.read(state.h);
      if (action == L"read") { status = "ready"; reason = previous.back() == '0' ? "generation-0" : "generation-1"; }
      else {
        need(previous.back() == '0', "stale-generation");
        // The lock pins serialization; retain no target handle across replacement.
        CloseHandle(state.h); state.h = INVALID_HANDLE_VALUE;
        auto pending = boundary.leaf(root.h, L"pending.bin", true);
        boundary.write(pending.h, boundary.encrypt("synthetic-state-v1:1"));
        if (action == L"hold-pending") { printf("{\"status\":\"pending\"}\n"); fflush(stdout); Sleep(15000); }
        if (action == L"pause-commit") {
          printf("{\"status\":\"pending\"}\n"); fflush(stdout);
          char release = 0; DWORD received = 0;
          need(ReadFile(GetStdHandle(STD_INPUT_HANDLE), &release, 1, &received, nullptr) && received == 1 && release == '1', "barrier-refused");
        }
        need(!boundary.exists(root.h, L"fence.bin"), "disconnect-intent");
        if (fault == L"before-replace") { status = "recovery-required"; reason = "pending-preserved"; }
        else { boundary.replace(root.h, pending.h); status = "committed"; reason = "synthetic-only"; }
      }
    }
  } catch (const std::exception& error) { status = replacing ? "recovery-required" : "blocked"; reason = error.what(); }
  printf("{\"status\":\"%s\",\"reason\":\"%s\",\"decrypts\":%u,\"mockRevokes\":%u}\n", status, reason, decrypts, revokes);
  return 0; // Harness MUST assert diagnostic outcomes, not just process exit.
}