/**
 * @file src/chrome-fleet.host.mts
 * @description Host Chrome / Chromium / B8G-Chrome process classifier, summarizer, and probe.
 *
 * Strictly `erasableSyntaxOnly: true` & zero-dependency compliant.
 */

import { execFileSync } from 'node:child_process';
import process from 'node:process';

export type ChromeProcessRole =
  | 'browser'
  | 'renderer'
  | 'gpu-process'
  | 'utility'
  | 'crashpad'
  | 'other';

export interface ChromeProcessInfo {
  readonly pid: number;
  readonly name: string;
  readonly role: ChromeProcessRole;
  readonly subType: string;
  readonly appUrl: string;
  readonly ramMb: number;
  readonly isB8gSovereign: boolean;
}

export interface ChromeFleetSummary {
  readonly totalProcesses: number;
  readonly totalRamMb: number;
  readonly byRole: Readonly<Record<ChromeProcessRole, number>>;
  readonly sovereignCount: number;
  readonly processes: readonly ChromeProcessInfo[];
}

const TYPE_FLAG_RE = /(?:^|\s)--type=(?:"([^"]*)"|'([^']*)'|(\S+))/;
const UTILITY_SUB_TYPE_RE = /(?:^|\s)--utility-sub-type=(?:"([^"]*)"|'([^']*)'|(\S+))/;
const APP_FLAG_RE = /(?:^|\s)--app=(?:"([^"]*)"|'([^']*)'|(\S+))/;

const SOVEREIGN_MARKERS: readonly string[] = [
  'b8g-chromium-real',
  'b8g_chrome',
  'b8g-hyperscreen',
  'vm-profiles',
];

const UNIX_CHROME_LINE_RE = /(?:chrome|chromium|b8g_chrome|msedge)/i;
const PS_LINE_RE = /^\s*(\d+)\s+(\d+)\s+(\S+)\s*(.*)$/;

function extractFlag(commandLine: string, pattern: RegExp): string {
  const match = pattern.exec(commandLine);
  if (!match) {
    return '';
  }
  return match[1] ?? match[2] ?? match[3] ?? '';
}

function resolveRole(rawType: string): ChromeProcessRole {
  if (rawType === '') {
    return 'browser';
  }
  if (rawType === 'renderer') {
    return 'renderer';
  }
  if (rawType === 'gpu-process') {
    return 'gpu-process';
  }
  if (rawType === 'utility') {
    return 'utility';
  }
  if (rawType === 'crashpad-handler' || rawType === 'crashpad') {
    return 'crashpad';
  }
  return 'other';
}

export function classifyChromeProcess(
  pid: number,
  name: string,
  commandLine: string,
  workingSetBytes: number,
): ChromeProcessInfo {
  const rawType = extractFlag(commandLine, TYPE_FLAG_RE);
  const role = resolveRole(rawType);
  const subType = extractFlag(commandLine, UTILITY_SUB_TYPE_RE);
  const appUrl = extractFlag(commandLine, APP_FLAG_RE);

  const haystack = `${name} ${commandLine}`.toLowerCase();
  const isB8gSovereign = SOVEREIGN_MARKERS.some((marker) => haystack.includes(marker));

  const safeBytes = Number.isFinite(workingSetBytes) && workingSetBytes > 0 ? workingSetBytes : 0;
  const ramMb = Number((safeBytes / (1024 * 1024)).toFixed(1));

  return {
    pid,
    name,
    role,
    subType,
    appUrl,
    ramMb,
    isB8gSovereign,
  };
}

export function summarizeChromeFleet(
  processes: readonly ChromeProcessInfo[],
): ChromeFleetSummary {
  const byRole: Record<ChromeProcessRole, number> = {
    browser: 0,
    renderer: 0,
    'gpu-process': 0,
    utility: 0,
    crashpad: 0,
    other: 0,
  };

  let rawRamMb = 0;
  let sovereignCount = 0;

  for (const proc of processes) {
    byRole[proc.role] += 1;
    rawRamMb += proc.ramMb;
    if (proc.isB8gSovereign) {
      sovereignCount += 1;
    }
  }

  return {
    totalProcesses: processes.length,
    totalRamMb: Number(rawRamMb.toFixed(1)),
    byRole,
    sovereignCount,
    processes: [...processes],
  };
}

interface Win32ProcessRecord {
  readonly ProcessId?: unknown;
  readonly Name?: unknown;
  readonly WorkingSetSize?: unknown;
  readonly CommandLine?: unknown;
}

function probeWin32ChromeFleet(): ChromeFleetSummary {
  const psCommand =
    'Get-CimInstance Win32_Process -Filter "Name=\'chrome.exe\' OR Name=\'b8g_chrome.exe\' OR Name=\'msedge.exe\'" | Select-Object ProcessId,Name,WorkingSetSize,CommandLine | ConvertTo-Json -Compress';

  const output = execFileSync('powershell.exe', ['-NoProfile', '-Command', psCommand], {
    encoding: 'utf8',
    timeout: 2500,
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
  }).trim();

  if (output === '') {
    return summarizeChromeFleet([]);
  }

  const parsed: unknown = JSON.parse(output);
  const rows: readonly Win32ProcessRecord[] = Array.isArray(parsed)
    ? (parsed as readonly Win32ProcessRecord[])
    : parsed !== null && typeof parsed === 'object'
      ? [parsed as Win32ProcessRecord]
      : [];

  const processes: ChromeProcessInfo[] = [];
  for (const row of rows) {
    const pid = typeof row.ProcessId === 'number' ? row.ProcessId : Number(row.ProcessId);
    if (!Number.isInteger(pid) || pid <= 0) {
      continue;
    }
    const name = typeof row.Name === 'string' ? row.Name : '';
    const commandLine = typeof row.CommandLine === 'string' ? row.CommandLine : '';
    const workingSetBytes =
      typeof row.WorkingSetSize === 'number'
        ? row.WorkingSetSize
        : Number(row.WorkingSetSize ?? 0);

    processes.push(classifyChromeProcess(pid, name, commandLine, workingSetBytes));
  }

  return summarizeChromeFleet(processes);
}

function probeUnixChromeFleet(): ChromeFleetSummary {
  const output = execFileSync('ps', ['-eo', 'pid,rss,comm,args'], {
    encoding: 'utf8',
    timeout: 2500,
    maxBuffer: 16 * 1024 * 1024,
  });

  const processes: ChromeProcessInfo[] = [];
  const lines = output.split(/\r?\n/);

  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line) {
      continue;
    }
    const match = PS_LINE_RE.exec(line);
    if (!match) {
      continue;
    }

    const pid = Number(match[1]);
    const rssKb = Number(match[2]);
    const comm = match[3] ?? '';
    const args = match[4] ?? '';

    if (!Number.isInteger(pid) || pid <= 0) {
      continue;
    }
    if (!UNIX_CHROME_LINE_RE.test(comm) && !UNIX_CHROME_LINE_RE.test(args)) {
      continue;
    }

    const workingSetBytes = Number.isFinite(rssKb) && rssKb > 0 ? rssKb * 1024 : 0;
    processes.push(classifyChromeProcess(pid, comm, args, workingSetBytes));
  }

  return summarizeChromeFleet(processes);
}

export function probeHostChromeFleet(): ChromeFleetSummary {
  try {
    if (process.platform === 'win32') {
      return probeWin32ChromeFleet();
    }
    return probeUnixChromeFleet();
  } catch {
    return summarizeChromeFleet([]);
  }
}

export function terminateChromeProcess(
  pid: number,
): { readonly ok: boolean; readonly error?: string } {
  if (!Number.isInteger(pid) || pid <= 0) {
    return { ok: false, error: `Invalid process ID: ${String(pid)}` };
  }

  try {
    process.kill(pid);
    return { ok: true };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, error: message };
  }
}
