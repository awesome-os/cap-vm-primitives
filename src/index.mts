/**
 * @file src/index.mts
 * @description Standalone VM primitives capability exports (`@awesome-os/cap-vm-primitives`).
 */

export {
  B8G_IVSHMEM_HEADER_BYTES,
  B8G_IVSHMEM_MAGIC,
  B8gIvshmemBridge,
  type ConsumedFrame,
  type DirtyRect,
  type IvshmemFrameHeader,
} from './ivshmem-bridge.mts';

export {
  SAMPLE_HOST_PCI_TOPOLOGY,
  buildQemuLaunchSpec,
  verifyIommuPassthrough,
  type HypervisorAccel,
  type PassthroughValidationResult,
  type PciDevice,
  type PciDeviceKind,
  type QemuLaunchOptions,
  type QemuLaunchSpec,
} from './vfio-passthrough.mts';

export {
  MANDATORY_B8G_KERNEL_FLAGS,
  runTestBoxPreflight,
  verifyB8gDefconfig,
  type DefconfigVerificationResult,
  type PreflightCheckItem,
  type TestBoxPreflightReport,
} from './preflight.host.mts';

export {
  classifyChromeProcess,
  probeHostChromeFleet,
  summarizeChromeFleet,
  terminateChromeProcess,
  type ChromeFleetSummary,
  type ChromeProcessInfo,
  type ChromeProcessRole,
} from './chrome-fleet.host.mts';
