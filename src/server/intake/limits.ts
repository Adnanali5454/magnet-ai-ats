/** Hard limits for intake. Every limit has a plain message; all can be changed with an environment variable (docs/DEPLOYMENT.md). */
const n = (name: string, d: number) => {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? v : d;
};
export const limits = () => ({
  maxFileBytes: n("MAGNET_INTAKE_MAX_FILE_MB", 25) * 1024 * 1024,
  maxFilesPerBatch: n("MAGNET_INTAKE_MAX_FILES", 2000),
  maxFilesPerRequest: n("MAGNET_INTAKE_MAX_FILES_PER_REQUEST", 50),
  maxRequestBytes: n("MAGNET_INTAKE_MAX_REQUEST_MB", 100) * 1024 * 1024,
  maxZipEntries: n("MAGNET_INTAKE_MAX_ZIP_ENTRIES", 2000),
  maxZipUnpackedBytes: n("MAGNET_INTAKE_MAX_UNPACKED_MB", 1024) * 1024 * 1024,
  maxZipRatio: n("MAGNET_INTAKE_MAX_ZIP_RATIO", 100),
  maxImportRows: n("MAGNET_IMPORT_MAX_ROWS", 5000),
  maxImportBytes: n("MAGNET_IMPORT_MAX_MB", 10) * 1024 * 1024,
  maxImportColumns: 100,
});
