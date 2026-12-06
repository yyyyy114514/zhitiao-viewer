// Build-time helper: compresses a binary file using Windows native Cabinet.dll LZMS (64 MiB block window)
// Usage: lzms-pack.exe <inputPath> <outputPath>

#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>

#define COMPRESS_ALG_LZMS 5u
#define COMPRESS_INFO_BLOCK_SIZE 1
#define LZMS_BLOCK_SIZE_BYTES (64u * 1024u * 1024u)

typedef BOOL (WINAPI *PFN_CreateCompressor)(DWORD Algorithm, PVOID AllocationRoutines, PVOID *CompressorHandle);
typedef BOOL (WINAPI *PFN_SetCompressorInformation)(PVOID CompressorHandle, int CompressInformationClass, LPCVOID CompressInformation, SIZE_T CompressInformationSize);
typedef BOOL (WINAPI *PFN_Compress)(PVOID CompressorHandle, LPCVOID UncompressedData, SIZE_T UncompressedDataSize, PVOID CompressedBuffer, SIZE_T CompressedBufferSize, PSIZE_T CompressedDataSize);
typedef BOOL (WINAPI *PFN_CloseCompressor)(PVOID CompressorHandle);

static BOOL readAll(const char *path, uint8_t **outBuf, size_t *outLen) {
  FILE *f = fopen(path, "rb");
  if (!f) return FALSE;
  if (_fseeki64(f, 0, SEEK_END) != 0) { fclose(f); return FALSE; }
  __int64 sz = _ftelli64(f);
  if (sz <= 0) { fclose(f); return FALSE; }
  if (_fseeki64(f, 0, SEEK_SET) != 0) { fclose(f); return FALSE; }
  uint8_t *buf = (uint8_t *)malloc((size_t)sz);
  if (!buf) { fclose(f); return FALSE; }
  size_t got = fread(buf, 1, (size_t)sz, f);
  fclose(f);
  if (got != (size_t)sz) { free(buf); return FALSE; }
  *outBuf = buf;
  *outLen = (size_t)sz;
  return TRUE;
}

static BOOL writeAll(const char *path, const uint8_t *buf, size_t len) {
  FILE *f = fopen(path, "wb");
  if (!f) return FALSE;
  size_t put = fwrite(buf, 1, len, f);
  fclose(f);
  return put == len;
}

int main(int argc, char **argv) {
  if (argc != 3) {
    fprintf(stderr, "Usage: lzms-pack <input> <output>\n");
    return 2;
  }
  uint8_t *raw = NULL;
  size_t rawLen = 0;
  if (!readAll(argv[1], &raw, &rawLen)) {
    fprintf(stderr, "Failed to read input: %s\n", argv[1]);
    return 1;
  }

  HMODULE hCab = LoadLibraryExA("Cabinet.dll", NULL, LOAD_LIBRARY_SEARCH_SYSTEM32);
  PFN_CreateCompressor fnCreate = hCab ? (PFN_CreateCompressor)GetProcAddress(hCab, "CreateCompressor") : NULL;
  PFN_SetCompressorInformation fnSetInfo = hCab ? (PFN_SetCompressorInformation)GetProcAddress(hCab, "SetCompressorInformation") : NULL;
  PFN_Compress fnCompress = hCab ? (PFN_Compress)GetProcAddress(hCab, "Compress") : NULL;
  PFN_CloseCompressor fnClose = hCab ? (PFN_CloseCompressor)GetProcAddress(hCab, "CloseCompressor") : NULL;
  if (!fnCreate || !fnCompress || !fnClose) {
    fprintf(stderr, "Cabinet.dll LZMS API unavailable.\n");
    if (hCab) FreeLibrary(hCab);
    free(raw);
    return 1;
  }

  PVOID hComp = NULL;
  if (!fnCreate(COMPRESS_ALG_LZMS, NULL, &hComp)) {
    fprintf(stderr, "CreateCompressor failed: %lu\n", (unsigned long)GetLastError());
    free(raw);
    FreeLibrary(hCab);
    return 1;
  }
  if (fnSetInfo) {
    DWORD blk = LZMS_BLOCK_SIZE_BYTES;
    fnSetInfo(hComp, COMPRESS_INFO_BLOCK_SIZE, &blk, sizeof(blk));
  }

  SIZE_T need = 0;
  if (!fnCompress(hComp, raw, rawLen, NULL, 0, &need)) {
    DWORD probeErr = GetLastError();
    if (probeErr != ERROR_INSUFFICIENT_BUFFER) {
      fprintf(stderr, "LZMS size probe failed: %lu\n", (unsigned long)probeErr);
      fnClose(hComp);
      FreeLibrary(hCab);
      free(raw);
      return 1;
    }
  }
  if (need == 0) need = rawLen + 65536;

  uint8_t *out = (uint8_t *)malloc(need);
  if (!out) {
    fnClose(hComp);
    FreeLibrary(hCab);
    free(raw);
    return 1;
  }

  SIZE_T compLen = 0;
  BOOL ok = fnCompress(hComp, raw, rawLen, out, need, &compLen);
  DWORD lastErr = ok ? 0 : GetLastError();
  fnClose(hComp);
  FreeLibrary(hCab);
  free(raw);

  if (!ok || compLen == 0) {
    fprintf(stderr, "LZMS Compress failed: %lu\n", (unsigned long)lastErr);
    free(out);
    return 1;
  }

  if (!writeAll(argv[2], out, compLen)) {
    fprintf(stderr, "Failed to write output: %s\n", argv[2]);
    free(out);
    return 1;
  }
  free(out);
  printf("LZMS packed %zu -> %zu bytes (%.2f MB)\n", rawLen, compLen, (double)compLen / 1048576.0);
  return 0;
}
