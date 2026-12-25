import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  classifyChromeProcess,
  summarizeChromeFleet,
  terminateChromeProcess,
  type ChromeProcessInfo,
} from '../src/chrome-fleet.host.mts';

const MB = 1024 * 1024;

describe('classifyChromeProcess', () => {
  it('classifies a browser process when --type is absent', () => {
    const proc = classifyChromeProcess(
      1001,
      'chrome.exe',
      '"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" --profile-directory=Default',
      152.34 * MB,
    );

    assert.deepEqual(proc, {
      pid: 1001,
      name: 'chrome.exe',
      role: 'browser',
      subType: '',
      appUrl: '',
      ramMb: 152.3,
      isB8gSovereign: false,
    });
  });

  it('classifies renderer and gpu-process roles', () => {
    const renderer = classifyChromeProcess(
      1002,
      'chrome.exe',
      'chrome.exe --type=renderer --lang=en-US --renderer-client-id=4',
      88.6 * MB,
    );
    const gpu = classifyChromeProcess(
      1003,
      'chrome.exe',
      'chrome.exe --type=gpu-process --gpu-preferences=UAAAAAAAAAAgAAAE',
      64 * MB,
    );

    assert.equal(renderer.role, 'renderer');
    assert.equal(renderer.ramMb, 88.6);
    assert.equal(gpu.role, 'gpu-process');
    assert.equal(gpu.ramMb, 64);
  });

  it('classifies utility processes and extracts --utility-sub-type', () => {
    const netUtil = classifyChromeProcess(
      1004,
      'chrome.exe',
      'chrome.exe --type=utility --utility-sub-type=network.mojom.NetworkService --lang=en-US',
      42.1 * MB,
    );

    assert.equal(netUtil.role, 'utility');
    assert.equal(netUtil.subType, 'network.mojom.NetworkService');
    assert.equal(netUtil.ramMb, 42.1);
  });

  it('classifies crashpad-handler and unknown --type values', () => {
    const crashpad = classifyChromeProcess(
      1005,
      'chrome.exe',
      'chrome.exe --type=crashpad-handler --monitor-self-annotation=ptype=crashpad-handler',
      12.4 * MB,
    );
    const other = classifyChromeProcess(
      1006,
      'chrome',
      '/usr/bin/chrome --type=zygote',
      18 * MB,
    );

    assert.equal(crashpad.role, 'crashpad');
    assert.equal(other.role, 'other');
  });

  it('extracts --app URLs in both unquoted and quoted forms', () => {
    const unquoted = classifyChromeProcess(
      1007,
      'chrome.exe',
      'chrome.exe --app=https://b8g.local/cockpit --user-data-dir=E:\\vm-profiles\\cockpit',
      95 * MB,
    );
    const quoted = classifyChromeProcess(
      1008,
      'chrome.exe',
      'chrome.exe --app="https://b8g.local/view?title=Fleet Explorer" --new-window',
      50 * MB,
    );

    assert.equal(unquoted.role, 'browser');
    assert.equal(unquoted.appUrl, 'https://b8g.local/cockpit');
    assert.equal(unquoted.isB8gSovereign, true);
    assert.equal(quoted.appUrl, 'https://b8g.local/view?title=Fleet Explorer');
  });

  it('detects sovereign processes across all B8G markers', () => {
    const byName = classifyChromeProcess(2001, 'b8g_chrome.exe', 'b8g_chrome.exe', 20 * MB);
    const byChromiumReal = classifyChromeProcess(
      2002,
      'chrome.exe',
      'E:\\b8g-chromium-real\\chrome.exe --type=renderer',
      20 * MB,
    );
    const byHyperscreen = classifyChromeProcess(
      2003,
      'chrome.exe',
      'chrome.exe --app=https://localhost:4173/b8g-hyperscreen',
      20 * MB,
    );
    const byVmProfiles = classifyChromeProcess(
      2004,
      'chrome.exe',
      'chrome.exe --user-data-dir="E:\\awesome-os\\vm-profiles\\alpha"',
      20 * MB,
    );
    const regular = classifyChromeProcess(
      2005,
      'msedge.exe',
      'msedge.exe --type=renderer',
      20 * MB,
    );

    assert.equal(byName.isB8gSovereign, true);
    assert.equal(byChromiumReal.isB8gSovereign, true);
    assert.equal(byHyperscreen.isB8gSovereign, true);
    assert.equal(byVmProfiles.isB8gSovereign, true);
    assert.equal(regular.isB8gSovereign, false);
  });
});

describe('summarizeChromeFleet', () => {
  it('computes accurate totals, role counts, and sovereign counts', () => {
    const fleet: readonly ChromeProcessInfo[] = [
      classifyChromeProcess(
        3001,
        'b8g_chrome.exe',
        'b8g_chrome.exe --app=https://b8g-hyperscreen.local',
        120.1 * MB,
      ),
      classifyChromeProcess(
        3002,
        'b8g_chrome.exe',
        'b8g_chrome.exe --type=renderer',
        80.2 * MB,
      ),
      classifyChromeProcess(
        3003,
        'chrome.exe',
        'chrome.exe --type=gpu-process',
        55.3 * MB,
      ),
      classifyChromeProcess(
        3004,
        'chrome.exe',
        'chrome.exe --type=utility --utility-sub-type=network.mojom.NetworkService',
        30.4 * MB,
      ),
      classifyChromeProcess(
        3005,
        'chrome.exe',
        'chrome.exe --type=crashpad-handler',
        10.0 * MB,
      ),
    ];

    const summary = summarizeChromeFleet(fleet);

    assert.equal(summary.totalProcesses, 5);
    assert.equal(summary.totalRamMb, 296);
    assert.equal(summary.sovereignCount, 2);
    assert.deepEqual(summary.byRole, {
      browser: 1,
      renderer: 1,
      'gpu-process': 1,
      utility: 1,
      crashpad: 1,
      other: 0,
    });
    assert.equal(summary.processes.length, 5);
  });

  it('returns zeroed summary for an empty fleet', () => {
    const summary = summarizeChromeFleet([]);

    assert.equal(summary.totalProcesses, 0);
    assert.equal(summary.totalRamMb, 0);
    assert.equal(summary.sovereignCount, 0);
    assert.deepEqual(summary.byRole, {
      browser: 0,
      renderer: 0,
      'gpu-process': 0,
      utility: 0,
      crashpad: 0,
      other: 0,
    });
    assert.deepEqual(summary.processes, []);
  });
});

describe('terminateChromeProcess', () => {
  it('rejects invalid PIDs without attempting to kill', () => {
    assert.equal(terminateChromeProcess(0).ok, false);
    assert.equal(terminateChromeProcess(-42).ok, false);
    assert.equal(terminateChromeProcess(12.5).ok, false);
    assert.equal(terminateChromeProcess(Number.NaN).ok, false);
  });
});
