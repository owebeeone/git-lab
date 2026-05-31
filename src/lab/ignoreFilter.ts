import type { RepoStatus, WorkspaceTreeEntry } from './types';

export const DEFAULT_FILE_IGNORE_PATTERNS = [
  '.git',
  '.hg',
  '.svn',
  '.griplab',
  '.grip-lab',
  '__pycache__',
  '.pytest_cache',
  '.mypy_cache',
  '.ruff_cache',
  '.venv',
  'venv',
  'node_modules',
  'dist',
  'build',
  'coverage',
  'scratch',
  '.DS_Store',
];

export function parseIgnoreText(value: string): string[] {
  const seen = new Set<string>();
  const patterns: string[] = [];
  for (const line of value.split(/\r?\n/)) {
    const pattern = line.trim().replaceAll('\\', '/');
    if (!pattern || pattern.startsWith('#') || seen.has(pattern)) continue;
    seen.add(pattern);
    patterns.push(pattern);
  }
  return patterns;
}

export function ignoreText(patterns: string[]): string {
  return normalizePatterns(patterns).join('\n');
}

export function normalizePatterns(patterns: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const pattern of patterns) {
    const cleaned = String(pattern).trim().replaceAll('\\', '/');
    if (!cleaned || cleaned.startsWith('#') || seen.has(cleaned)) continue;
    seen.add(cleaned);
    out.push(cleaned);
  }
  return out;
}

export function filterWorkspaceEntries(
  entries: WorkspaceTreeEntry[],
  patterns: string[],
  enabled: boolean,
): WorkspaceTreeEntry[] {
  if (!enabled) return entries;
  return entries.filter((entry) => !isIgnoredPath(joinPath(entry.repoPath, entry.path), patterns));
}

export function filterRepoStatuses(
  repos: RepoStatus[],
  patterns: string[],
  enabled: boolean,
): RepoStatus[] {
  if (!enabled) return repos;
  return repos.map((repo) => {
    const changedFiles = repo.changedFiles.filter((file) => !isIgnoredPath(joinPath(repo.path, file.path), patterns));
    return {
      ...repo,
      changedFiles,
      dirty: changedFiles.some((file) => file.change !== 'ignored'),
    };
  });
}

export function isIgnoredPath(path: string, patterns: string[]): boolean {
  const normalized = trimSlashes(path.replaceAll('\\', '/'));
  if (!normalized) return false;
  const parts = normalized.split('/').filter(Boolean);
  return normalizePatterns(patterns).some((pattern) => matchesPattern(normalized, parts, pattern));
}

function matchesPattern(path: string, parts: string[], pattern: string): boolean {
  const normalized = trimSlashes(pattern);
  if (!normalized) return false;
  if (normalized.includes('/')) return globToRegExp(normalized).test(path);
  const segmentMatcher = globToRegExp(normalized);
  return parts.some((part) => segmentMatcher.test(part));
}

function globToRegExp(pattern: string): RegExp {
  let out = '^';
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (ch === '*') {
      if (pattern[i + 1] === '*') {
        out += '.*';
        i += 1;
      } else {
        out += '[^/]*';
      }
    } else if (ch === '?') {
      out += '[^/]';
    } else {
      out += escapeRegExp(ch);
    }
  }
  return new RegExp(`${out}$`);
}

function escapeRegExp(value: string): string {
  return value.replace(/[|\\{}()[\]^$+?.]/g, '\\$&');
}

function trimSlashes(value: string): string {
  return value.replace(/^\/+|\/+$/g, '');
}

function joinPath(...parts: string[]): string {
  return parts.filter(Boolean).join('/');
}
