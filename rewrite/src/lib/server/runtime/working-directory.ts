import { constants } from "node:fs";
import { access, readdir, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import type { WorkingDirectoryListing } from "../../contracts";
import { ApiError } from "../errors";

export async function requireWorkingDirectory(path: string) {
  try {
    if ((await stat(path)).isDirectory()) {
      await access(path, constants.R_OK | constants.X_OK);
      return;
    }
  } catch {
    // A project folder can be moved, unmounted or become inaccessible.
  }
  throw new ApiError(409, "WORKING_DIRECTORY_UNAVAILABLE", "Working directory is unavailable");
}

export async function resolveWorkingDirectory(path: string) {
  if (isAbsolute(path)) {
    try {
      const canonical = await realpath(path);
      await requireWorkingDirectory(canonical);
      return canonical;
    } catch {
      // Return the same validation error for paths the server cannot use.
    }
  }
  throw new ApiError(400, "INVALID_WORKING_DIRECTORY", "Working directory must be an accessible absolute directory");
}

export async function listWorkingDirectories(requested: string | null): Promise<WorkingDirectoryListing> {
  const path = await resolveWorkingDirectory(requested ?? homedir());
  const entries = await readdir(path, { withFileTypes: true }).catch(() => {
    throw new ApiError(400, "INVALID_WORKING_DIRECTORY", "Cannot list working directory");
  });
  const folders = (await Promise.all(entries.map(async (entry) => {
    const child = join(path, entry.name);
    const isDirectory = entry.isDirectory() ||
      (entry.isSymbolicLink() && (await stat(child).catch(() => undefined))?.isDirectory());
    return isDirectory ? [{ name: entry.name, path: child }] : [];
  }))).flat();
  folders.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  const parent = dirname(path);
  return { path, parentPath: parent === path ? null : parent, folders };
}
