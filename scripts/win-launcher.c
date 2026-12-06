// Pure Win32 Unicode single-file launcher for zhitiao-viewer
// Decompresses embedded Windows-native LZMS payload once into %LOCALAPPDATA%\zhitiao-viewer\runtime\<tag>\
// and launches the Node SEA core instantaneously on all subsequent runs while preserving ZT_EXE_DIR.

#ifndef UNICODE
#define UNICODE
#endif
#ifndef _UNICODE
#define _UNICODE
#endif
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define COMPRESS_ALG_LZMS 5u
#define TRAILER_SIZE 40u
#define MAGIC_STR "ZTLZMS01"
#define MAX_UNCOMPRESSED_SIZE (512ull * 1024ull * 1024ull)

typedef BOOL (WINAPI *PFN_CreateDecompressor)(DWORD Algorithm, PVOID AllocationRoutines, PVOID *DecompressorHandle);
typedef BOOL (WINAPI *PFN_Decompress)(PVOID DecompressorHandle, LPCVOID CompressedData, SIZE_T CompressedDataSize, PVOID UncompressedBuffer, SIZE_T UncompressedBufferSize, PSIZE_T UncompressedDataSize);
typedef BOOL (WINAPI *PFN_CloseDecompressor)(PVOID DecompressorHandle);

static BOOL WINAPI ignoreCtrlHandler(DWORD ctrlType) {
  if (ctrlType == CTRL_C_EVENT || ctrlType == CTRL_BREAK_EVENT) {
    // Let the child Node SEA process receive SIGINT and gracefully close SQLite
    return TRUE;
  }
  return FALSE;
}

static uint64_t readU64LE(const uint8_t *p) {
  uint64_t v = 0;
  for (int i = 0; i < 8; i++) v |= ((uint64_t)p[i]) << (8 * i);
  return v;
}

static BOOL readExact(HANDLE h, void *buf, uint64_t total) {
  uint8_t *dst = (uint8_t *)buf;
  uint64_t done = 0;
  while (done < total) {
    DWORD chunk = (total - done > (4u * 1024u * 1024u)) ? (4u * 1024u * 1024u) : (DWORD)(total - done);
    DWORD got = 0;
    if (!ReadFile(h, dst + done, chunk, &got, NULL) || got == 0) return FALSE;
    done += got;
  }
  return TRUE;
}

static BOOL writeExact(HANDLE h, const void *buf, uint64_t total) {
  const uint8_t *src = (const uint8_t *)buf;
  uint64_t done = 0;
  while (done < total) {
    DWORD chunk = (total - done > (4u * 1024u * 1024u)) ? (4u * 1024u * 1024u) : (DWORD)(total - done);
    DWORD put = 0;
    if (!WriteFile(h, src + done, chunk, &put, NULL) || put == 0) return FALSE;
    done += put;
  }
  return TRUE;
}

static BOOL ensureDirRecursive(const wchar_t *dir) {
  wchar_t tmp[4096];
  size_t len = wcslen(dir);
  if (len == 0 || len >= 4090) return FALSE;
  memcpy(tmp, dir, (len + 1) * sizeof(wchar_t));
  for (size_t i = 0; i < len; i++) {
    if (tmp[i] == L'\\' || tmp[i] == L'/') {
      if (i == 2 && tmp[1] == L':') continue;
      if (i == 0) continue;
      wchar_t saved = tmp[i];
      tmp[i] = L'\0';
      CreateDirectoryW(tmp, NULL);
      tmp[i] = saved;
    }
  }
  if (!CreateDirectoryW(tmp, NULL)) {
    DWORD err = GetLastError();
    if (err != ERROR_ALREADY_EXISTS) return FALSE;
  }
  return TRUE;
}

static BOOL checkCachedBinary(const wchar_t *path, uint64_t expectedSize) {
  WIN32_FILE_ATTRIBUTE_DATA fad;
  if (!GetFileAttributesExW(path, GetFileExInfoStandard, &fad)) return FALSE;
  if (fad.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) return FALSE;
  uint64_t sz = (((uint64_t)fad.nFileSizeHigh) << 32) | (uint64_t)fad.nFileSizeLow;
  if (sz != expectedSize) return FALSE;
  HANDLE h = CreateFileW(path, GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, NULL, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, NULL);
  if (h == INVALID_HANDLE_VALUE) return FALSE;
  uint8_t mz[2] = {0, 0};
  DWORD got = 0;
  BOOL ok = ReadFile(h, mz, 2, &got, NULL) && got == 2 && mz[0] == 'M' && mz[1] == 'Z';
  CloseHandle(h);
  return ok;
}

static void deleteDirectoryFiles(const wchar_t *dir) {
  wchar_t subPat[4096];
  _snwprintf(subPat, 4095, L"%s\\*", dir);
  subPat[4095] = L'\0';
  WIN32_FIND_DATAW sfd;
  HANDLE hSub = FindFirstFileW(subPat, &sfd);
  if (hSub == INVALID_HANDLE_VALUE) return;
  do {
    if (wcscmp(sfd.cFileName, L".") == 0 || wcscmp(sfd.cFileName, L"..") == 0) continue;
    if (sfd.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) continue;
    wchar_t filePath[4096];
    _snwprintf(filePath, 4095, L"%s\\%s", dir, sfd.cFileName);
    filePath[4095] = L'\0';
    DeleteFileW(filePath);
  } while (FindNextFileW(hSub, &sfd));
  FindClose(hSub);
}

static void pruneOldRuntimeCaches(const wchar_t *runtimeRoot, const wchar_t *keepTag) {
  wchar_t pattern[4096];
  _snwprintf(pattern, 4095, L"%s\\*", runtimeRoot);
  pattern[4095] = L'\0';
  WIN32_FIND_DATAW fd;
  HANDLE hFind = FindFirstFileW(pattern, &fd);
  if (hFind == INVALID_HANDLE_VALUE) return;
  do {
    if (!(fd.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY)) continue;
    if (wcscmp(fd.cFileName, L".") == 0 || wcscmp(fd.cFileName, L"..") == 0) continue;
    if (wcscmp(fd.cFileName, keepTag) == 0) continue;
    wchar_t oldDir[4096];
    _snwprintf(oldDir, 4095, L"%s\\%s", runtimeRoot, fd.cFileName);
    oldDir[4095] = L'\0';
    deleteDirectoryFiles(oldDir);
    RemoveDirectoryW(oldDir);
  } while (FindNextFileW(hFind, &fd));
  FindClose(hFind);
}

static const wchar_t *skipArgv0(const wchar_t *cmd) {
  const wchar_t *p = cmd;
  while (*p == L' ' || *p == L'\t') p++;
  if (*p == L'"') {
    p++;
    while (*p && *p != L'"') p++;
    if (*p == L'"') p++;
  } else {
    while (*p && *p != L' ' && *p != L'\t') p++;
  }
  return p;
}

static void writeUtf8Console(const char *utf8) {
  DWORD written = 0;
  HANDLE hOut = GetStdHandle(STD_OUTPUT_HANDLE);
  if (!hOut || hOut == INVALID_HANDLE_VALUE) return;
  DWORD mode = 0;
  if (GetConsoleMode(hOut, &mode)) {
    int wlen = MultiByteToWideChar(CP_UTF8, 0, utf8, -1, NULL, 0);
    if (wlen > 1) {
      wchar_t *wbuf = (wchar_t *)malloc((size_t)wlen * sizeof(wchar_t));
      if (wbuf) {
        MultiByteToWideChar(CP_UTF8, 0, utf8, -1, wbuf, wlen);
        WriteConsoleW(hOut, wbuf, (DWORD)(wlen - 1), &written, NULL);
        free(wbuf);
        return;
      }
    }
  }
  WriteFile(hOut, utf8, (DWORD)strlen(utf8), &written, NULL);
}

static BOOL hasQuietFlag(const wchar_t *restArgs) {
  const wchar_t *p = restArgs;
  while (*p) {
    while (*p == L' ' || *p == L'\t') p++;
    if (!*p) break;
    const wchar_t *start = p;
    while (*p && *p != L' ' && *p != L'\t') p++;
    size_t len = (size_t)(p - start);
    if (len == 7 && wcsncmp(start, L"--quiet", 7) == 0) return TRUE;
  }
  return FALSE;
}

int wmain(int argc, wchar_t **argv) {
  (void)argc;
  (void)argv;
  SetConsoleOutputCP(65001);
  SetConsoleTitleW(L"纸条阅览器");
  const wchar_t *restArgs = skipArgv0(GetCommandLineW());
  if (!hasQuietFlag(restArgs)) {
    writeUtf8Console("  正在启动...\r\n");
    SetEnvironmentVariableW(L"ZT_LAUNCHER_PRINTED_START", L"1");
  }

  wchar_t selfPath[4096];
  DWORD selfLen = GetModuleFileNameW(NULL, selfPath, 4095);
  if (selfLen == 0 || selfLen >= 4095) {
    writeUtf8Console("[ERROR] Failed to resolve executable path.\r\n");
    return 1;
  }
  selfPath[selfLen] = L'\0';

  wchar_t exeDir[4096];
  wcscpy(exeDir, selfPath);
  wchar_t *lastSlash = wcsrchr(exeDir, L'\\');
  if (lastSlash) *lastSlash = L'\0';

  HANDLE hSelf = CreateFileW(selfPath, GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_DELETE, NULL, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, NULL);
  if (hSelf == INVALID_HANDLE_VALUE) {
    writeUtf8Console("[ERROR] Unable to open launcher binary.\r\n");
    return 1;
  }

  LARGE_INTEGER fileSizeLI;
  if (!GetFileSizeEx(hSelf, &fileSizeLI) || (uint64_t)fileSizeLI.QuadPart <= TRAILER_SIZE) {
    CloseHandle(hSelf);
    writeUtf8Console("[ERROR] Invalid executable package (missing payload trailer).\r\n");
    return 1;
  }
  uint64_t totalFileSize = (uint64_t)fileSizeLI.QuadPart;

  LARGE_INTEGER seekPos;
  seekPos.QuadPart = (LONGLONG)(totalFileSize - TRAILER_SIZE);
  uint8_t trailer[TRAILER_SIZE];
  if (!SetFilePointerEx(hSelf, seekPos, NULL, FILE_BEGIN) || !readExact(hSelf, trailer, TRAILER_SIZE)) {
    CloseHandle(hSelf);
    writeUtf8Console("[ERROR] Failed to read package trailer.\r\n");
    return 1;
  }

  if (memcmp(trailer + 32, MAGIC_STR, 8) != 0) {
    CloseHandle(hSelf);
    writeUtf8Console("[ERROR] Package integrity check failed (bad magic).\r\n");
    return 1;
  }

  uint64_t compOffset = readU64LE(trailer + 0);
  uint64_t compSize = readU64LE(trailer + 8);
  uint64_t rawSize = readU64LE(trailer + 16);
  uint64_t payloadLimit = totalFileSize - TRAILER_SIZE;
  if (compSize == 0 || rawSize == 0 || rawSize > MAX_UNCOMPRESSED_SIZE ||
      compOffset > payloadLimit || compSize > payloadLimit - compOffset) {
    CloseHandle(hSelf);
    writeUtf8Console("[ERROR] Package header bounds invalid.\r\n");
    return 1;
  }

  wchar_t buildTag[16];
  for (int i = 0; i < 8; i++) {
    char c = (char)trailer[24 + i];
    if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F'))) c = '0';
    buildTag[i] = (wchar_t)c;
  }
  buildTag[8] = L'\0';

  // Resolve persistent per-user runtime cache directory (%LOCALAPPDATA%\zhitiao-viewer\runtime\<buildTag>)
  wchar_t cacheBase[4096];
  DWORD envLen = GetEnvironmentVariableW(L"LOCALAPPDATA", cacheBase, 4000);
  if (envLen == 0 || envLen >= 4000) {
    envLen = GetTempPathW(4000, cacheBase);
    if (envLen == 0 || envLen >= 4000) {
      CloseHandle(hSelf);
      writeUtf8Console("[ERROR] Failed to locate local cache directory.\r\n");
      return 1;
    }
  }
  while (envLen > 1 && (cacheBase[envLen - 1] == L'\\' || cacheBase[envLen - 1] == L'/')) {
    cacheBase[--envLen] = L'\0';
  }

  wchar_t runtimeRoot[4096], tagDir[4096], coreExePath[4096];
  _snwprintf(runtimeRoot, 4095, L"%s\\zhitiao-viewer\\runtime", cacheBase);
  runtimeRoot[4095] = L'\0';
  _snwprintf(tagDir, 4095, L"%s\\%s", runtimeRoot, buildTag);
  tagDir[4095] = L'\0';
  _snwprintf(coreExePath, 4095, L"%s\\zhitiao-core.exe", tagDir);
  coreExePath[4095] = L'\0';

  if (!checkCachedBinary(coreExePath, rawSize)) {
    if (!ensureDirRecursive(tagDir)) {
      CloseHandle(hSelf);
      writeUtf8Console("[ERROR] Failed to create runtime cache folder.\r\n");
      return 1;
    }

    uint8_t *compBuf = (uint8_t *)malloc((size_t)compSize);
    uint8_t *rawBuf = (uint8_t *)malloc((size_t)rawSize);
    if (!compBuf || !rawBuf) {
      free(compBuf);
      free(rawBuf);
      CloseHandle(hSelf);
      writeUtf8Console("[ERROR] Out of memory while unpacking runtime.\r\n");
      return 1;
    }

    LARGE_INTEGER compPos;
    compPos.QuadPart = (LONGLONG)compOffset;
    if (!SetFilePointerEx(hSelf, compPos, NULL, FILE_BEGIN) || !readExact(hSelf, compBuf, compSize)) {
      free(compBuf);
      free(rawBuf);
      CloseHandle(hSelf);
      writeUtf8Console("[ERROR] Failed to read compressed payload.\r\n");
      return 1;
    }

    HMODULE hCab = LoadLibraryExW(L"Cabinet.dll", NULL, LOAD_LIBRARY_SEARCH_SYSTEM32);
    PFN_CreateDecompressor fnCreate = hCab ? (PFN_CreateDecompressor)GetProcAddress(hCab, "CreateDecompressor") : NULL;
    PFN_Decompress fnDecomp = hCab ? (PFN_Decompress)GetProcAddress(hCab, "Decompress") : NULL;
    PFN_CloseDecompressor fnClose = hCab ? (PFN_CloseDecompressor)GetProcAddress(hCab, "CloseDecompressor") : NULL;
    if (!fnCreate || !fnDecomp || !fnClose) {
      if (hCab) FreeLibrary(hCab);
      free(compBuf);
      free(rawBuf);
      CloseHandle(hSelf);
      writeUtf8Console("[ERROR] Windows Cabinet.dll LZMS API unavailable (Windows 8+ required).\r\n");
      return 1;
    }

    PVOID hDecomp = NULL;
    SIZE_T outSz = 0;
    BOOL ok = fnCreate(COMPRESS_ALG_LZMS, NULL, &hDecomp) &&
              fnDecomp(hDecomp, compBuf, (SIZE_T)compSize, rawBuf, (SIZE_T)rawSize, &outSz) &&
              (uint64_t)outSz == rawSize &&
              rawSize >= 2 && rawBuf[0] == 'M' && rawBuf[1] == 'Z';
    if (hDecomp) fnClose(hDecomp);
    FreeLibrary(hCab);
    free(compBuf);

    if (!ok) {
      free(rawBuf);
      CloseHandle(hSelf);
      writeUtf8Console("[ERROR] Failed to decompress embedded runtime payload.\r\n");
      return 1;
    }

    wchar_t tmpPath[4096];
    _snwprintf(tmpPath, 4095, L"%s\\zhitiao-core.exe.tmp.%lu", tagDir, (unsigned long)GetCurrentProcessId());
    tmpPath[4095] = L'\0';

    HANDLE hOut = CreateFileW(tmpPath, GENERIC_WRITE, 0, NULL, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, NULL);
    if (hOut == INVALID_HANDLE_VALUE) {
      free(rawBuf);
      CloseHandle(hSelf);
      writeUtf8Console("[ERROR] Unable to write runtime cache file.\r\n");
      return 1;
    }
    BOOL wOk = writeExact(hOut, rawBuf, rawSize);
    CloseHandle(hOut);
    free(rawBuf);

    if (!wOk) {
      DeleteFileW(tmpPath);
      CloseHandle(hSelf);
      writeUtf8Console("[ERROR] Failed while writing unpacked runtime.\r\n");
      return 1;
    }

    if (!MoveFileExW(tmpPath, coreExePath, MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH)) {
      DeleteFileW(tmpPath);
      if (!checkCachedBinary(coreExePath, rawSize)) {
        CloseHandle(hSelf);
        writeUtf8Console("[ERROR] Failed to finalize runtime cache file.\r\n");
        return 1;
      }
    }
    // Prune older runtime caches ONLY after the new unpacked runtime is safely committed on disk
    pruneOldRuntimeCaches(runtimeRoot, buildTag);
  }
  CloseHandle(hSelf);

  // Preserve outer .exe directory so mutable data/ is always created beside the user's single-file .exe!
  wchar_t existingDir[8];
  if (GetEnvironmentVariableW(L"ZT_EXE_DIR", existingDir, 8) == 0) {
    SetEnvironmentVariableW(L"ZT_EXE_DIR", exeDir);
  }

  // Forward original command line verbatim after argv[0]
  size_t cmdLen = wcslen(coreExePath) + wcslen(restArgs) + 8;
  wchar_t *cmdLine = (wchar_t *)malloc(cmdLen * sizeof(wchar_t));
  if (!cmdLine) return 1;
  _snwprintf(cmdLine, cmdLen, L"\"%s\"%s", coreExePath, restArgs);
  cmdLine[cmdLen - 1] = L'\0';

  // Bind child to a Job Object so closing the console or stopping the launcher never orphans zhitiao-core.exe
  HANDLE hJob = CreateJobObjectW(NULL, NULL);
  if (hJob) {
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION jeli;
    ZeroMemory(&jeli, sizeof(jeli));
    jeli.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_BREAKAWAY_OK;
    SetInformationJobObject(hJob, JobObjectExtendedLimitInformation, &jeli, sizeof(jeli));
  }

  SetConsoleCtrlHandler(ignoreCtrlHandler, TRUE);

  STARTUPINFOW si;
  PROCESS_INFORMATION pi;
  ZeroMemory(&si, sizeof(si));
  ZeroMemory(&pi, sizeof(pi));
  si.cb = sizeof(si);

  BOOL created = CreateProcessW(
      coreExePath,
      cmdLine,
      NULL,
      NULL,
      FALSE,
      CREATE_SUSPENDED,
      NULL,
      exeDir,
      &si,
      &pi);
  free(cmdLine);

  if (!created) {
    if (hJob) CloseHandle(hJob);
    writeUtf8Console("[ERROR] Failed to launch zhitiao-core runtime.\r\n");
    return 1;
  }

  if (hJob) {
    if (!AssignProcessToJobObject(hJob, pi.hProcess)) {
      // Non-fatal on nested job environments without breakaway, continue launching child
      CloseHandle(hJob);
      hJob = NULL;
    }
  }
  ResumeThread(pi.hThread);
  CloseHandle(pi.hThread);

  WaitForSingleObject(pi.hProcess, INFINITE);
  DWORD exitCode = 0;
  GetExitCodeProcess(pi.hProcess, &exitCode);
  CloseHandle(pi.hProcess);
  if (hJob) CloseHandle(hJob);
  return (int)exitCode;
}
