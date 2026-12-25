/**
 * @file src/preflight.host.mts
 * @description 1-Second Test-Box Readiness Preflight Check.
 *
 * Audits the actual host machine (OS, CPU, RAM, sovereign B8G-Chrome, QEMU, cross-compiled
 * Win64 & Linux b8g-guest-agent, staged UEFI ESP, T2-SDE Architectural-Land pkgsel, and
 * 20-flag b8g_defconfig closure gate) and returns a clear READY / OPTIONAL / MISSING scorecard.
 *
 * Self-contained adaptation from `E:\awesome-os\intersections\b8g-vm-manager\preflight.host.mts`
 * with `verifyB8gDefconfig` inlined from `sections/b8g-linux-distro/index.mts`.
 *
 * Strictly `erasableSyntaxOnly: true` & zero-dependency compliant.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

export const MANDATORY_B8G_KERNEL_FLAGS: readonly string[] = [
  'CONFIG_64BIT=y',
  'CONFIG_EFI_STUB=y',
  'CONFIG_NAMESPACES=y',
  'CONFIG_CGROUPS=y',
  'CONFIG_OVERLAY_FS=y',
  'CONFIG_USER_NS=y',
  'CONFIG_SECCOMP=y',
  'CONFIG_KVM=y',
  'CONFIG_VFIO_PCI=y',
  'CONFIG_IOMMU_SUPPORT=y',
  'CONFIG_NTSYNC=y',
  'CONFIG_ANDROID_BINDER_IPC=y',
  'CONFIG_ANDROID_BINDERFS=y',
  'CONFIG_VIRTIO_BLK=y',
  'CONFIG_VIRTIO_NET=y',
  'CONFIG_VIRTIO_FS=y',
  'CONFIG_VIRTIO_VSOCKETS=y',
  'CONFIG_DRM_VIRTIO_GPU=y',
  'CONFIG_UIO_PCI_GENERIC=y',
  'CONFIG_BLK_DEV_NVME=y',
];

export interface DefconfigVerificationResult {
  readonly ok: boolean;
  readonly presentCount: number;
  readonly missingFlags: readonly string[];
}

export function verifyB8gDefconfig(defconfigText: string): DefconfigVerificationResult {
  const lines = new Set(
    defconfigText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !l.startsWith('#')),
  );
  const missingFlags: string[] = [];
  for (const flag of MANDATORY_B8G_KERNEL_FLAGS) {
    if (!lines.has(flag)) missingFlags.push(flag);
  }
  return {
    ok: missingFlags.length === 0,
    presentCount: MANDATORY_B8G_KERNEL_FLAGS.length - missingFlags.length,
    missingFlags,
  };
}

export interface PreflightCheckItem {
  readonly id: string;
  readonly label: string;
  readonly status: 'READY' | 'OPTIONAL' | 'MISSING';
  readonly detail: string;
}

export interface TestBoxPreflightReport {
  readonly platform: string;
  readonly arch: string;
  readonly cpuCores: number;
  readonly totalRamGb: number;
  readonly readyCount: number;
  readonly totalChecks: number;
  readonly items: readonly PreflightCheckItem[];
}

function discoverBinaryOnHost(
  envVarName: string,
  fileNames: readonly string[],
  extraRoots: readonly string[],
  maxDepth: number = 2,
): string | undefined {
  const fromEnv = process.env[envVarName];
  if (fromEnv && fs.existsSync(fromEnv)) return fromEnv;

  const pathDirs = (process.env.PATH ?? '')
    .split(path.delimiter)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);

  const roots = Array.from(new Set([...pathDirs, ...extraRoots]));
  const nameSet = new Set(fileNames.map((n) => n.toLowerCase()));

  // Fast direct hit check first across all roots
  for (const dir of roots) {
    if (!fs.existsSync(dir)) continue;
    for (const fname of fileNames) {
      const candidate = path.join(dir, fname);
      if (fs.existsSync(candidate)) return candidate;
    }
  }

  // Bounded shallow exploration (maxDepth) across explicit extraRoots only
  const visited = new Set<string>();
  const scanDir = (dir: string, depth: number): string | undefined => {
    if (depth > maxDepth || visited.has(dir)) return undefined;
    visited.add(dir);
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return undefined;
    }
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isFile() && nameSet.has(ent.name.toLowerCase())) {
        return full;
      }
    }
    if (depth < maxDepth) {
      for (const ent of entries) {
        if (!ent.isDirectory()) continue;
        if (ent.name === 'node_modules' || ent.name === '.git' || ent.name === 'Windows') continue;
        const found = scanDir(path.join(dir, ent.name), depth + 1);
        if (found) return found;
      }
    }
    return undefined;
  };

  for (const root of extraRoots) {
    if (!fs.existsSync(root)) continue;
    const hit = scanDir(root, 0);
    if (hit) return hit;
  }
  return undefined;
}

export function runTestBoxPreflight(workspaceRoot: string, chromeCandidates: readonly string[]): TestBoxPreflightReport {
  const items: PreflightCheckItem[] = [];
  const home = os.homedir();
  const localAppData = process.env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local');

  const foundChrome =
    chromeCandidates.find((c) => fs.existsSync(c)) ??
    discoverBinaryOnHost(
      'B8G_CHROME_PATH',
      ['chrome.exe', 'b8g_chrome.exe', 'chromium', 'google-chrome'],
      ['E:\\b8g-chromium-real\\src\\out', 'C:\\Program Files\\Google\\Chrome', localAppData],
      2,
    );
  items.push({
    id: 'host-chrome',
    label: 'Sovereign B8G-Chrome Host Window Engine',
    status: foundChrome ? 'READY' : 'MISSING',
    detail: foundChrome ?? 'Not found; build B8G-Chrome or set B8G_CHROME_PATH',
  });

  const foundQemu = discoverBinaryOnHost(
    'B8G_QEMU_PATH',
    ['qemu-system-x86_64.exe', 'qemu-system-x86_64'],
    [
      'C:\\Program Files\\qemu',
      'C:\\Program Files (x86)\\qemu',
      'C:\\msys64\\ucrt64\\bin',
      'C:\\msys64\\mingw64\\bin',
      'C:\\tools',
      path.join(home, 'scoop', 'shims'),
      path.join(home, 'scoop', 'apps', 'qemu'),
      path.join(localAppData, 'Programs'),
      'E:\\',
      path.join(workspaceRoot, '.b8g-cas'),
      path.join(workspaceRoot, 'bin'),
    ],
    2,
  );
  items.push({
    id: 'host-qemu',
    label: 'QEMU Hypervisor Binary (WHPX / KVM / HVF)',
    status: foundQemu ? 'READY' : 'OPTIONAL',
    detail: foundQemu ?? 'Not found on PATH or standard/E:\\ roots (install: winget install SoftwareFreedomConservancy.QEMU)',
  });

  const winAgent = path.join(workspaceRoot, '.b8g-cas', 'b8g-guest-agent-win64.exe');
  const linuxAgent = path.join(workspaceRoot, '.b8g-cas', 'b8g-guest-agent-linux-x64');
  const agentsOk = fs.existsSync(winAgent) && fs.existsSync(linuxAgent);
  items.push({
    id: 'guest-agents',
    label: 'Cross-Compiled b8g-guest-agent (Win64 PE + Linux ELF64)',
    status: agentsOk ? 'READY' : 'OPTIONAL',
    detail: agentsOk
      ? `Win64=${fs.statSync(winAgent).size}B · LinuxELF64=${fs.statSync(linuxAgent).size}B`
      : 'Run Zig CC cross-compile on intersections/b8g-vm-manager/b8g_guest_agent.c',
  });

  const initramfs = path.join(workspaceRoot, '.b8g-cas', 'b8g-uefi-esp', 'b8g', 'b8g-initramfs.cpio');
  const pkgsel = path.join(workspaceRoot, '.b8g-cas', 'b8g-uefi-esp', 'b8g', 'b8g-architectural-land.pkgsel');
  const espOk = fs.existsSync(initramfs) && fs.existsSync(pkgsel);
  items.push({
    id: 'uefi-esp',
    label: 'Staged Bare-Metal UEFI ESP (initramfs.cpio + T2 pkgsel)',
    status: espOk ? 'READY' : 'OPTIONAL',
    detail: espOk
      ? `initramfs=${fs.statSync(initramfs).size}B · pkgsel=${fs.statSync(pkgsel).size}B`
      : 'Run .\\bin\\b8g-distro.ps1 stage && .\\bin\\b8g-distro.ps1 t2-gate',
  });

  const foundKernel = discoverBinaryOnHost(
    'B8G_KERNEL_PATH',
    ['BOOTX64.EFI', 'b8g-vmlinuz-x86_64', 'bzImage', 'vmlinuz'],
    [
      path.join(workspaceRoot, '.b8g-cas', 'b8g-uefi-esp'),
      path.join(workspaceRoot, '.b8g-cas'),
      'E:\\b8g-releases',
      path.join(workspaceRoot, 't2-release'),
    ],
    2,
  );
  items.push({
    id: 'boot-efi',
    label: 'Compiled B8G-Linux Kernel (EFI/BOOT/BOOTX64.EFI)',
    status: foundKernel ? 'READY' : 'OPTIONAL',
    detail: foundKernel
      ? `${foundKernel} (${fs.statSync(foundKernel).size}B)`
      : 'Compile once on Linux/T2 host via .b8g-cas/b8g-uefi-esp/b8g/build-kernel-in-linux.sh',
  });

  const defconfigPath = path.join(workspaceRoot, 'sections', 'b8g-linux-distro', 'b8g_defconfig');
  const defCheck = fs.existsSync(defconfigPath)
    ? verifyB8gDefconfig(fs.readFileSync(defconfigPath, 'utf8'))
    : { ok: false, presentCount: 0, missingFlags: ['b8g_defconfig missing'] };
  items.push({
    id: 'defconfig-gate',
    label: 'B8G-Linux Kernel Flag Closure Gate (KVM/VFIO/NTSYNC/VirtIO)',
    status: defCheck.ok ? 'READY' : 'MISSING',
    detail: defCheck.ok
      ? `${defCheck.presentCount}/${defCheck.presentCount} mandatory flags verified`
      : `Missing: ${defCheck.missingFlags.join(', ')}`,
  });

  return {
    platform: os.platform(),
    arch: os.arch(),
    cpuCores: os.cpus().length,
    totalRamGb: Number((os.totalmem() / (1024 * 1024 * 1024)).toFixed(1)),
    readyCount: items.filter((i) => i.status === 'READY').length,
    totalChecks: items.length,
    items,
  };
}
