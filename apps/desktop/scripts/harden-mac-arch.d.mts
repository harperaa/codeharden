/** Remove the native files the Mac app for `arch` never loads; returns the removed folders. */
export function pruneMacModules(modules: string, arch: string): string[];

/** What a file is a program or library for (`darwin-arm64`, `windows`, ...); empty for others. */
export function binaryTargets(file: string): string[];

/** The programs under `dir` that don't run natively on a Mac of architecture `arch`. */
export function foreignBinaries(dir: string, arch: string): string[];

/** Throws when the packed `.app` holds a program for another system or architecture. */
export function checkMacArch(app: string, arch: string): void;
