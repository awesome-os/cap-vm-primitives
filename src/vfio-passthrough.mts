/**
 * @file src/vfio-passthrough.mts
 * @description PCIe / IOMMU / VFIO GPU Passthrough Verifier & QEMU/KVM/WHPX Launch Synthesizer.
 *
 * Strictly `erasableSyntaxOnly: true` & zero-dependency compliant.
 */

export type PciDeviceKind =
  | 'gpu'
  | 'gpu-audio'
  | 'nvme'
  | 'usb-controller'
  | 'nic';

export interface PciDevice {
  readonly address: string;
  readonly vendorId: string;
  readonly deviceId: string;
  readonly name: string;
  readonly kind: PciDeviceKind;
  readonly iommuGroup: number;
  readonly hostCritical?: boolean;
}

export interface PassthroughValidationResult {
  readonly ok: boolean;
  readonly boundDevices: readonly PciDevice[];
  readonly violations: readonly string[];
  readonly warnings: readonly string[];
}

export type HypervisorAccel = 'kvm' | 'whpx' | 'hvf' | 'tcg';

export interface QemuLaunchOptions {
  readonly name: string;
  readonly guestOs: 'windows' | 'linux' | 't2-sde';
  readonly accel: HypervisorAccel;
  readonly vcpus: number;
  readonly memoryMb: number;
  readonly diskImage: string;
  readonly vncDisplay?: number;
  readonly ivshmemArenaMb?: number;
  readonly passthroughDevices?: readonly PciDevice[];
}

export interface QemuLaunchSpec {
  readonly binary: string;
  readonly accel: HypervisorAccel;
  readonly args: readonly string[];
  readonly commandLine: string;
  readonly ivshmemArenaMb: number;
  readonly ovmfEnabled: boolean;
  readonly hyperVEnlightenments: boolean;
}

/**
 * Realistic workstation / NAS PCIe host topology for validation and testing:
 * - IOMMU Group 1: Discrete RTX GPU + companion HDMI Audio function
 * - IOMMU Group 2: Host Boot NVMe (hostCritical: true)
 * - IOMMU Group 3: Dedicated NVMe Storage
 * - IOMMU Group 4: USB-C Host Controller
 * - IOMMU Group 5: 10GbE NIC
 */
export const SAMPLE_HOST_PCI_TOPOLOGY: readonly PciDevice[] = Object.freeze([
  Object.freeze({
    address: '0000:01:00.0',
    vendorId: '10de',
    deviceId: '2684',
    name: 'NVIDIA GeForce RTX 4090',
    kind: 'gpu' as const,
    iommuGroup: 1,
  }),
  Object.freeze({
    address: '0000:01:00.1',
    vendorId: '10de',
    deviceId: '22ba',
    name: 'NVIDIA AD102 High Definition Audio Controller',
    kind: 'gpu-audio' as const,
    iommuGroup: 1,
  }),
  Object.freeze({
    address: '0000:02:00.0',
    vendorId: '144d',
    deviceId: 'a80a',
    name: 'Samsung 990 PRO Host Boot NVMe',
    kind: 'nvme' as const,
    iommuGroup: 2,
    hostCritical: true,
  }),
  Object.freeze({
    address: '0000:03:00.0',
    vendorId: '144d',
    deviceId: 'a80c',
    name: 'Samsung PM9A3 Dedicated NVMe Storage',
    kind: 'nvme' as const,
    iommuGroup: 3,
  }),
  Object.freeze({
    address: '0000:04:00.0',
    vendorId: '1b21',
    deviceId: '2142',
    name: 'ASMedia ASM2142 USB-C Host Controller',
    kind: 'usb-controller' as const,
    iommuGroup: 4,
  }),
  Object.freeze({
    address: '0000:05:00.0',
    vendorId: '8086',
    deviceId: '1563',
    name: 'Intel Ethernet Controller X550 10GbE',
    kind: 'nic' as const,
    iommuGroup: 5,
  }),
]);

/**
 * Enforces Boundary-Verified IOMMU Isolation for VFIO PCIe passthrough:
 * 1. Every requested PCI address must exist in `hostDevices`.
 * 2. Atomic IOMMU Group Invariant: binding any device in IOMMU group G requires
 *    binding ALL other devices in group G (e.g. GPU + HDMI Audio).
 * 3. Host-Critical Safety Gate: rejects `hostCritical: true` devices unless
 *    `allowHostCriticalOverride === true`.
 */
export function verifyIommuPassthrough(
  requestedAddresses: readonly string[],
  hostDevices: readonly PciDevice[],
  allowHostCriticalOverride = false,
): PassthroughValidationResult {
  const violations: string[] = [];
  const warnings: string[] = [];

  const byAddress = new Map<string, PciDevice>();
  const byGroup = new Map<number, PciDevice[]>();

  for (const device of hostDevices) {
    byAddress.set(device.address, device);
    const groupList = byGroup.get(device.iommuGroup);
    if (groupList !== undefined) {
      groupList.push(device);
    } else {
      byGroup.set(device.iommuGroup, [device]);
    }
  }

  const seenRequested = new Set<string>();
  const matchedDevices: PciDevice[] = [];
  const touchedGroups = new Set<number>();

  for (const address of requestedAddresses) {
    if (seenRequested.has(address)) {
      warnings.push(`Duplicate PCI address requested: ${address}`);
      continue;
    }
    seenRequested.add(address);

    const device = byAddress.get(address);
    if (device === undefined) {
      violations.push(
        `PCI device ${address} does not exist in the host PCI topology.`,
      );
      continue;
    }

    matchedDevices.push(device);
    touchedGroups.add(device.iommuGroup);

    if (device.hostCritical === true) {
      if (allowHostCriticalOverride) {
        warnings.push(
          `Host-critical safety gate overridden for ${device.address} (${device.name}); host stability may be impacted.`,
        );
      } else {
        violations.push(
          `Host-critical device ${device.address} (${device.name}) cannot be passed through without explicit allowHostCriticalOverride.`,
        );
      }
    }
  }

  for (const groupId of touchedGroups) {
    const groupMembers = byGroup.get(groupId) ?? [];
    const missingMembers = groupMembers.filter(
      (member) => !seenRequested.has(member.address),
    );

    if (missingMembers.length > 0) {
      const missingSummary = missingMembers
        .map((m) => `${m.address} (${m.name} [${m.kind}])`)
        .join(', ');
      violations.push(
        `Atomic IOMMU Group ${groupId} violation: all devices in group ${groupId} must be bound together. Missing: ${missingSummary}.`,
      );
    }
  }

  const ok = violations.length === 0;

  return {
    ok,
    boundDevices: ok ? matchedDevices : [],
    violations,
    warnings,
  };
}

function quoteArg(arg: string): string {
  if (arg.length === 0 || /[\s"'\\]/.test(arg)) {
    return `"${arg.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
  }
  return arg;
}

const HYPERV_ENLIGHTENMENT_FLAGS =
  'hv_relaxed,hv_spinlocks=0x1fff,hv_vapic,hv_time,hv_vendor_id=b8gsovereign';

/**
 * Synthesizes an auditable `qemu-system-x86_64` launch specification with:
 * - Q35 machine type & explicit hypervisor accelerator (`kvm`, `whpx`, `hvf`, `tcg`)
 * - OVMF UEFI firmware pflash drives
 * - VirtIO storage (`virtio-blk-pci`), networking (`virtio-net-pci`), and display (`virtio-gpu-gl`)
 * - `ivshmem-plain` shared memory arena for `B8G_ARENA_V1`
 * - Hyper-V enlightenments for native Windows guests (including `kvm=off` when GPU passthrough is active on KVM)
 * - `-device vfio-pci,host=<addr>` for each bound PCIe passthrough device
 */
export function buildQemuLaunchSpec(opts: QemuLaunchOptions): QemuLaunchSpec {
  const binary = 'qemu-system-x86_64';
  const ivshmemArenaMb = opts.ivshmemArenaMb ?? 64;
  const ovmfEnabled = true;
  const hyperVEnlightenments = opts.guestOs === 'windows';
  const passthroughDevices = opts.passthroughDevices ?? [];
  const hasGpuPassthrough = passthroughDevices.some((d) => d.kind === 'gpu');

  const cpuParts: string[] = [opts.accel === 'tcg' ? 'max' : 'host'];
  if (hyperVEnlightenments) {
    cpuParts.push(HYPERV_ENLIGHTENMENT_FLAGS);
    if (hasGpuPassthrough && opts.accel === 'kvm') {
      cpuParts.push('kvm=off');
    }
  }

  const args: string[] = [
    '-name',
    opts.name,
    '-machine',
    'q35',
    '-accel',
    opts.accel,
    '-cpu',
    cpuParts.join(','),
    '-smp',
    String(opts.vcpus),
    '-m',
    String(opts.memoryMb),
    // OVMF UEFI firmware
    '-drive',
    'if=pflash,format=raw,readonly=on,file=/usr/share/OVMF/OVMF_CODE.fd',
    '-drive',
    `if=pflash,format=raw,file=${opts.name}-OVMF_VARS.fd`,
    // VirtIO Block storage
    '-drive',
    `file=${opts.diskImage},if=none,id=drive0,format=qcow2`,
    '-device',
    'virtio-blk-pci,drive=drive0',
    // VirtIO Networking
    '-netdev',
    'user,id=net0',
    '-device',
    'virtio-net-pci,netdev=net0',
    // VirtIO GPU GL display adapter
    '-device',
    'virtio-gpu-gl',
  ];

  if (opts.vncDisplay !== undefined) {
    args.push('-vnc', `127.0.0.1:${opts.vncDisplay}`);
  } else {
    args.push('-display', 'none');
  }

  if (ivshmemArenaMb > 0) {
    args.push(
      '-object',
      `memory-backend-file,size=${ivshmemArenaMb}M,share=on,mem-path=/dev/shm/b8g-arena-v1-${opts.name},id=b8g-arena-v1`,
      '-device',
      'ivshmem-plain,memdev=b8g-arena-v1',
    );
  }

  for (const device of passthroughDevices) {
    args.push('-device', `vfio-pci,host=${device.address}`);
  }

  const commandLine = [binary, ...args].map(quoteArg).join(' ');

  return {
    binary,
    accel: opts.accel,
    args,
    commandLine,
    ivshmemArenaMb,
    ovmfEnabled,
    hyperVEnlightenments,
  };
}
