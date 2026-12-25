/**
 * @file src/capability.mts
 * @description Awesome-OS Capability entrypoint (`io.github.awesome-os.cap-vm-primitives`).
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  B8gIvshmemBridge,
  buildQemuLaunchSpec,
  classifyChromeProcess,
  probeHostChromeFleet,
  runTestBoxPreflight,
  summarizeChromeFleet,
  terminateChromeProcess,
  verifyB8gDefconfig,
  verifyIommuPassthrough,
  type ChromeProcessInfo,
  type PciDevice,
  type QemuLaunchOptions,
} from './index.mts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

export const capabilityManifest = JSON.parse(
  readFileSync(join(root, 'manifest.json'), 'utf8'),
) as Record<string, unknown>;

export function createVmPrimitivesCapability() {
  return {
    'vm.ivshmem.createBridge': (maxWidth?: number, maxHeight?: number, useShared?: boolean) =>
      new B8gIvshmemBridge(maxWidth, maxHeight, useShared),
    'vm.vfio.verifyIommu': (
      requestedAddresses: readonly string[],
      hostDevices: readonly PciDevice[],
      allowHostCriticalOverride?: boolean,
    ) => verifyIommuPassthrough(requestedAddresses, hostDevices, allowHostCriticalOverride),
    'vm.qemu.buildLaunchSpec': (opts: QemuLaunchOptions) => buildQemuLaunchSpec(opts),
    'vm.preflight.run': (workspaceRoot: string, chromeCandidates: readonly string[]) =>
      runTestBoxPreflight(workspaceRoot, chromeCandidates),
    'vm.preflight.verifyDefconfig': (defconfigText: string) => verifyB8gDefconfig(defconfigText),
    'vm.chromeFleet.classify': (
      pid: number,
      name: string,
      commandLine: string,
      workingSetBytes: number,
    ) => classifyChromeProcess(pid, name, commandLine, workingSetBytes),
    'vm.chromeFleet.summarize': (processes: readonly ChromeProcessInfo[]) =>
      summarizeChromeFleet(processes),
    'vm.chromeFleet.probe': () => probeHostChromeFleet(),
    'vm.chromeFleet.terminate': (pid: number) => terminateChromeProcess(pid),
  };
}
