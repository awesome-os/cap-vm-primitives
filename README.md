# `@awesome-os/cap-vm-primitives`

Standalone, zero-dependency, `erasableSyntaxOnly: true` VM primitives extracted from `E:\awesome-os\intersections\b8g-vm-manager`.

- **Capability ID:** `io.github.awesome-os.cap-vm-primitives`
- **SemVer-Triplet:** `0.0.0-t69d7a6d1.3c841ca9.fad95197.0`
- **Zone / Plane:** `runtime` / `core`
- **Default Profile:** `x86_64-v3-b8g_v1@dispatch`
- **License:** Apache-2.0

## What IS Included

1. **`src/ivshmem-bridge.mts`** (`tests/ivshmem-bridge.test.mts`)
   - `B8gIvshmemBridge`: zero-copy `SharedArrayBuffer` / `ArrayBuffer` RGBA frame bridge matching the 64-byte `B8G_ARENA_V1` / `ivshmem-plain` header layout with seqlock sequence counters and `CapabilityToken` epoch fencing.
2. **`src/vfio-passthrough.mts`** (`tests/vfio-passthrough.test.mts`)
   - `verifyIommuPassthrough`: enforces atomic IOMMU group binding and blocks `hostCritical` devices unless explicitly overridden.
   - `buildQemuLaunchSpec`: synthesizes auditable `qemu-system-x86_64` launch arguments (Q35, `kvm`/`whpx`/`hvf`/`tcg`, OVMF, VirtIO, `ivshmem-plain`, Hyper-V enlightenments, `vfio-pci`).
   - `SAMPLE_HOST_PCI_TOPOLOGY`: static workstation topology fixture for validation/testing.
3. **`src/preflight.host.mts`**
   - `runTestBoxPreflight`: host readiness check for OS/CPU/RAM, Chrome/Chromium, QEMU binary discovery, guest-agent binaries, UEFI ESP staging, kernel EFI image, and kernel flag closure.
   - `MANDATORY_B8G_KERNEL_FLAGS` & `verifyB8gDefconfig`: inlined directly from `sections/b8g-linux-distro/index.mts` so the package has zero external or cross-repo imports.
4. **`src/chrome-fleet.host.mts`** (`tests/chrome-fleet.test.mts`)
   - `classifyChromeProcess`, `summarizeChromeFleet`, `probeHostChromeFleet`, and `terminateChromeProcess` for inspecting host Chrome/Chromium/B8G-Chrome processes (Win32 via PowerShell CIM query, Unix via `ps`).
5. **`src/index.mts` & `src/capability.mts`**
   - Direct ESM exports and the Awesome-OS capability adapter (`createVmPrimitivesCapability`).

## What is NOT Included

- **No live QEMU spawn/supervision loop** — `buildQemuLaunchSpec` only builds the command-line specification array/string; it does not spawn or manage running QEMU VMs.
- **No Chrome profile caches** — `.b8g-cas/vm-profiles` (~5.38 GB) is excluded.
- **No `QemuT2GuestDriver` mocks** — mock guest drivers were intentionally omitted.
- **No `cloud-*` modules** — unrelated cloud registry/tenant/vault/devops modules were omitted.
- **No `preflight.host.mts` unit test** — the upstream `b8g-vm-manager` directory did not contain a `preflight.test.mts`.

## Usage

```bash
npm test
```

Requires **Node.js 24+** (native `.mts` execution with `erasableSyntaxOnly: true` and zero npm dependencies).
