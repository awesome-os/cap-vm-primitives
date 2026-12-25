import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  SAMPLE_HOST_PCI_TOPOLOGY,
  verifyIommuPassthrough,
  buildQemuLaunchSpec,
} from '../src/vfio-passthrough.mts';

describe('verifyIommuPassthrough', () => {
  it('rejects passing GPU without its companion HDMI audio in the same IOMMU group', () => {
    const result = verifyIommuPassthrough(
      ['0000:01:00.0'],
      SAMPLE_HOST_PCI_TOPOLOGY,
    );

    assert.equal(result.ok, false);
    assert.equal(result.boundDevices.length, 0);
    assert.equal(result.violations.length, 1);
    assert.match(result.violations[0] ?? '', /IOMMU Group 1/i);
    assert.match(result.violations[0] ?? '', /0000:01:00\.1/);
  });

  it('passes cleanly when GPU and companion HDMI audio are bound together', () => {
    const result = verifyIommuPassthrough(
      ['0000:01:00.0', '0000:01:00.1'],
      SAMPLE_HOST_PCI_TOPOLOGY,
    );

    assert.equal(result.ok, true);
    assert.equal(result.violations.length, 0);
    assert.equal(result.warnings.length, 0);
    assert.equal(result.boundDevices.length, 2);
    assert.deepEqual(
      result.boundDevices.map((d) => d.address),
      ['0000:01:00.0', '0000:01:00.1'],
    );
  });

  it('rejects hostCritical boot NVMe by default and allows it only with explicit override', () => {
    const denied = verifyIommuPassthrough(
      ['0000:02:00.0'],
      SAMPLE_HOST_PCI_TOPOLOGY,
    );

    assert.equal(denied.ok, false);
    assert.equal(denied.boundDevices.length, 0);
    assert.equal(denied.violations.length, 1);
    assert.match(denied.violations[0] ?? '', /Host-critical/i);
    assert.match(denied.violations[0] ?? '', /0000:02:00\.0/);

    const overridden = verifyIommuPassthrough(
      ['0000:02:00.0'],
      SAMPLE_HOST_PCI_TOPOLOGY,
      true,
    );

    assert.equal(overridden.ok, true);
    assert.equal(overridden.violations.length, 0);
    assert.equal(overridden.boundDevices.length, 1);
    assert.equal(overridden.boundDevices[0]?.address, '0000:02:00.0');
    assert.equal(overridden.warnings.length, 1);
    assert.match(overridden.warnings[0] ?? '', /overridden/i);
  });

  it('rejects unknown PCI addresses not present in the host topology', () => {
    const result = verifyIommuPassthrough(
      ['0000:99:00.0'],
      SAMPLE_HOST_PCI_TOPOLOGY,
    );

    assert.equal(result.ok, false);
    assert.equal(result.boundDevices.length, 0);
    assert.equal(result.violations.length, 1);
    assert.match(result.violations[0] ?? '', /0000:99:00\.0/);
  });

  it('passes standalone non-critical devices (dedicated NVMe, USB-C, 10GbE NIC)', () => {
    const result = verifyIommuPassthrough(
      ['0000:03:00.0', '0000:04:00.0', '0000:05:00.0'],
      SAMPLE_HOST_PCI_TOPOLOGY,
    );

    assert.equal(result.ok, true);
    assert.equal(result.violations.length, 0);
    assert.equal(result.boundDevices.length, 3);
  });
});

describe('buildQemuLaunchSpec', () => {
  it('generates Q35, OVMF, Hyper-V enlightenments, vfio-pci, and ivshmem-plain for Windows on KVM', () => {
    const validation = verifyIommuPassthrough(
      ['0000:01:00.0', '0000:01:00.1'],
      SAMPLE_HOST_PCI_TOPOLOGY,
    );
    assert.equal(validation.ok, true);

    const spec = buildQemuLaunchSpec({
      name: 'win11-gaming',
      guestOs: 'windows',
      accel: 'kvm',
      vcpus: 12,
      memoryMb: 32768,
      diskImage: '/var/lib/b8g/win11-gaming.qcow2',
      vncDisplay: 1,
      ivshmemArenaMb: 128,
      passthroughDevices: validation.boundDevices,
    });

    assert.equal(spec.binary, 'qemu-system-x86_64');
    assert.equal(spec.accel, 'kvm');
    assert.equal(spec.ovmfEnabled, true);
    assert.equal(spec.hyperVEnlightenments, true);
    assert.equal(spec.ivshmemArenaMb, 128);

    const machineIdx = spec.args.indexOf('-machine');
    assert.notEqual(machineIdx, -1);
    assert.equal(spec.args[machineIdx + 1], 'q35');

    const accelIdx = spec.args.indexOf('-accel');
    assert.notEqual(accelIdx, -1);
    assert.equal(spec.args[accelIdx + 1], 'kvm');

    const cpuIdx = spec.args.indexOf('-cpu');
    assert.notEqual(cpuIdx, -1);
    const cpuValue = spec.args[cpuIdx + 1] ?? '';
    assert.match(
      cpuValue,
      /hv_relaxed,hv_spinlocks=0x1fff,hv_vapic,hv_time,hv_vendor_id=b8gsovereign/,
    );
    assert.match(cpuValue, /kvm=off/);

    assert.ok(spec.args.includes('virtio-blk-pci,drive=drive0'));
    assert.ok(spec.args.includes('virtio-net-pci,netdev=net0'));
    assert.ok(spec.args.includes('virtio-gpu-gl'));
    assert.ok(spec.args.includes('ivshmem-plain,memdev=b8g-arena-v1'));
    assert.ok(spec.args.includes('vfio-pci,host=0000:01:00.0'));
    assert.ok(spec.args.includes('vfio-pci,host=0000:01:00.1'));
    assert.ok(spec.commandLine.startsWith('qemu-system-x86_64 '));
    assert.match(spec.commandLine, /-device ivshmem-plain,memdev=b8g-arena-v1/);
    assert.match(spec.commandLine, /-device vfio-pci,host=0000:01:00\.0/);
  });

  it('uses -accel whpx for Windows 11 host accelerator', () => {
    const spec = buildQemuLaunchSpec({
      name: 'win11-host-vm',
      guestOs: 'windows',
      accel: 'whpx',
      vcpus: 8,
      memoryMb: 16384,
      diskImage: 'E:/vms/win11-host-vm.qcow2',
    });

    assert.equal(spec.accel, 'whpx');
    assert.equal(spec.hyperVEnlightenments, true);
    assert.equal(spec.ivshmemArenaMb, 64);

    const accelIdx = spec.args.indexOf('-accel');
    assert.notEqual(accelIdx, -1);
    assert.equal(spec.args[accelIdx + 1], 'whpx');
    assert.match(spec.commandLine, /-accel whpx/);
  });

  it('disables Hyper-V enlightenments for Linux and t2-sde guests', () => {
    const spec = buildQemuLaunchSpec({
      name: 't2-builder',
      guestOs: 't2-sde',
      accel: 'kvm',
      vcpus: 8,
      memoryMb: 8192,
      diskImage: '/var/lib/b8g/t2-builder.qcow2',
    });

    assert.equal(spec.hyperVEnlightenments, false);
    const cpuIdx = spec.args.indexOf('-cpu');
    assert.equal(spec.args[cpuIdx + 1], 'host');
  });
});
