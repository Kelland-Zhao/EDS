import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const backendCode = fs.readFileSync(new URL('./UpdtTop5BackfillBackend.js', import.meta.url), 'utf8');

function stripScriptWrapper(htmlText) {
  return htmlText
    .replace(/^\uFEFF/, '')
    .replace(/^\s*<script[^>]*>\s*/i, '')
    .replace(/\s*<\/script>\s*$/i, '');
}

function createSandbox(overrides = {}) {
  const shiftAppendedRows = [];
  const sheetUpdates = [];
  let lockReleased = false;

  const mockSheet1Data = overrides.sheet1Data || [
    ['日期', '车间', '机型', '标准机台号', 'UPDT', 'MDT / SPL / PM / CO', '周期报警记录', '交班记录 (含维修时间)', 'SDM 会议跟进', '⏱️ MDT 对账结论'],
    ['2026-12-14', 'TB1', 'HIM', 'H1HTA765', '32.09%', 'MDT: 7.42h, SPL: 0.23h, PM: 0.00%, CO: 0.00%', '无', '[A班] 漏油 | 【模具维修】：下模 (维修360分钟)', '无', '【核对】：系统 7.42 小时 vs 交班合计 6.00 小时。\n【结论】：漏报异常：系统时长远大于交班维修！'],
    ['2026-12-14', 'TB2', 'HIM', 'H2HTA317', '52.11%', 'MDT: 2.33h, SPL: 1.75h, PM: 0.00%, CO: 0.00%', '无', '无', '无', '【核对】：系统 2.33 小时 vs 交班合计 0.00 小时。\n【结论】：漏报异常：系统时长远大于交班维修！']
  ];

  const mockSheet1 = {
    getLastRow: () => mockSheet1Data.length,
    getLastColumn: () => mockSheet1Data[0].length,
    getRange: (row, col, numRows = 1, numCols = 1) => ({
      getDisplayValues: () => mockSheet1Data.slice(row - 1, row - 1 + numRows).map(r => r.slice(col - 1, col - 1 + numCols)),
      getValues: () => mockSheet1Data.slice(row - 1, row - 1 + numRows).map(r => r.slice(col - 1, col - 1 + numCols)),
      setValue: (val) => {
        sheetUpdates.push({ row, col, val });
        mockSheet1Data[row - 1][col - 1] = val;
      }
    })
  };

  const shiftHeaders = ["编号","班次","机台号","问题描述","处理过程","状态","维修人","维修时间","故障代码","工单号","交接人","提交日期","是否转保养","填写人","车间","工序","参与人数","机型","是否已安排PM跟进","是否需要填写故障报告","是否跟随","判断是否最后","直接原因","建议措施"];
  const mockShiftWs = {
    getLastRow: () => 1+shiftAppendedRows.length,
    getLastColumn: () => shiftHeaders.length,
    getRange: (r,c,n,m) => ({getValues:()=>[shiftHeaders,...shiftAppendedRows].slice(r-1,r-1+n).map(row=>row.slice(c-1,c-1+m))}),
    appendRow: (row) => {
      shiftAppendedRows.push(row);
    }
  };

  const sandbox = {
    console,
    JSON,
    Math,
    Date,
    Number,
    String,
    Array,
    Object,
    Boolean,
    RegExp,
    Error,
    Session: {
      getActiveUser: () => ({ getEmail: () => overrides.activeEmail ?? 'andy_lu@colpal.com' })
    },
    Utilities: {
      getUuid: () => "test-id",
      formatDate: (_d, _tz, fmt) => {
        if (fmt === 'yyyy-MM-dd') return '2026-12-14';
        if (fmt === 'yyyyMMddHHmmss') return '20261215114500';
        return '2026-12-15';
      }
    },
    LockService: {
      getScriptLock: () => ({
        tryLock: () => overrides.tryLock ?? true,
        releaseLock: () => { lockReleased = true; }
      })
    },
    SpreadsheetApp: {
      flush: () => {},
      openById: (id) => ({
        getSheetByName: (name) => {
          if (id === '1bB4uQ8-BPNkhgJIqhcoqs7ExwZoDmZ7Fv5UV9a6KAdo' && name === 'Sheet1') return mockSheet1;
          if (id === '10Fnrqc1AUiPqOi-b2UsKgR-Ww-BNdIla_HB_HjVdI0w' && name === 'Shift_Records') return mockShiftWs;
          return null;
        }
      })
    }
  };

  vm.createContext(sandbox);
  vm.runInContext(backendCode + fs.readFileSync(new URL('./UpdtTop5Preview.js', import.meta.url),'utf8'), sandbox);
  return { sandbox, shiftAppendedRows, sheetUpdates, getLockReleased: () => lockReleased };
}

test('permission resolution prioritizes EDS name and assigns defaultWorkshop', () => {
  const { sandbox } = createSandbox({ activeEmail: 'kelland_zhao@colpal.com' });

  const lu = sandbox.resolveUpdtTop5UserAccess_('卢少辉', 'kelland_zhao@colpal.com');
  assert.equal(lu.allowed, true);
  assert.equal(lu.displayName, '卢少辉');
  assert.equal(lu.defaultWorkshop, 'TB2');

  const ji = sandbox.resolveUpdtTop5UserAccess_('季勇', 'kelland_zhao@colpal.com');
  assert.equal(ji.allowed, true);
  assert.equal(ji.displayName, '季勇');
  assert.equal(ji.defaultWorkshop, 'TB1');

  const kelland = sandbox.resolveUpdtTop5UserAccess_('Kelland', 'other@colpal.com');
  assert.equal(kelland.allowed, true);
  assert.equal(kelland.defaultWorkshop, 'ALL');

  // Non-empty unauthorized EDS name must be rejected even if session email is Kelland (shared browser)
  const deniedByEdsName = sandbox.resolveUpdtTop5UserAccess_('张三', 'kelland_zhao@colpal.com');
  assert.equal(deniedByEdsName.allowed, false);

  // Empty EDS name falls back to session email
  const fallbackEmail = sandbox.resolveUpdtTop5UserAccess_('', 'andy_lu@colpal.com');
  assert.equal(fallbackEmail.allowed, true);
  assert.equal(fallbackEmail.displayName, '卢少辉');
  assert.equal(fallbackEmail.defaultWorkshop, 'TB2');
});

test('payload validation strictly requires status (no default) and core fields', () => {
  const { sandbox } = createSandbox();
  const basePayload = {
    date: '2026-12-14',
    workshop: 'TB2',
    machineNo: 'H2HTA317',
    shift: 'B班',
    category: '设备维修',
    status: '未解决/ Unsolved',
    problemDesc: '机械手报警',
    processDesc: '复位传感器',
    minutes: 60
  };

  assert.equal(sandbox.validateUpdtBackfillPayload_(basePayload).ok, true);

  for (const field of ['shift', 'category', 'status', 'problemDesc', 'processDesc']) {
    const bad = { ...basePayload, [field]: '' };
    const res = sandbox.validateUpdtBackfillPayload_(bad);
    assert.equal(res.ok, false, `Expected missing ${field} to fail validation`);
  }

  assert.equal(sandbox.validateUpdtBackfillPayload_({ ...basePayload, status: '进行中' }).ok, false);
  assert.equal(sandbox.validateUpdtBackfillPayload_({ ...basePayload, minutes: 0 }).ok, false);
  assert.equal(sandbox.validateUpdtBackfillPayload_({ ...basePayload, minutes: 1441 }).ok, false);
});

test('handover formatting, merging, and Shift_Records 4-line process block', () => {
  const { sandbox } = createSandbox();

  const line = sandbox.formatHandoverAppendLine_({
    shift: 'C班',
    problemDesc: '料斗堵料',
    category: '自动化维修',
    processDesc: '清理料道',
    minutes: 45
  });
  assert.equal(line, '[C班][早班补录] 料斗堵料 | 【自动化维修】：清理料道 (维修45分钟)');

  assert.equal(sandbox.mergeHandoverCellText_('无', line), line);
  assert.equal(sandbox.mergeHandoverCellText_('', line), line);
  assert.equal(sandbox.mergeHandoverCellText_('[A班] 原记录 (维修30分钟)', line), '[A班] 原记录 (维修30分钟)\n' + line);

  const block = sandbox.formatShiftProcessBlock_('模具维修', '更换顶针');
  assert.equal(block, '【设备维修】：\n【模具维修】：更换顶针\n【自动化维修】：\n【工艺调整】：');
});

test('MDT parsing, shift minute summation, and +/-0.5h reconciliation thresholds', () => {
  const { sandbox } = createSandbox();

  assert.equal(sandbox.parseSystemMdtHours_('MDT: 7.42h, SPL: 0.23h, PM: 0.00%, CO: 0.00%'), 7.42);
  assert.equal(sandbox.parseSystemMdtHours_('N/A'), null);

  const mins = sandbox.sumShiftMinutesFromHandover_(
    '[A班] 漏油 | 【模具维修】：下模 (维修360分钟)\n[B班][早班补录] 补充 | 【设备维修】：处理 (维修90分钟)'
  );
  assert.equal(mins, 450);

  // 7.42 - 7.50 = -0.08 -> within ±0.50h -> 相符
  const okRecon = sandbox.recomputeMdtReconciliation_(7.42, 450);
  assert.match(okRecon, /系统 7\.42 小时 vs 交班合计 7\.50 小时/);
  assert.match(okRecon, /MDT与维修时间相符/);

  // diff = +0.50 -> 相符; diff = +0.51 -> 漏报异常
  assert.match(sandbox.recomputeMdtReconciliation_(1.50, 60), /MDT与维修时间相符/);
  assert.match(sandbox.recomputeMdtReconciliation_(1.51, 60), /漏报异常/);

  // diff = -0.50 -> 相符; diff = -0.58 -> 多报异常
  assert.match(sandbox.recomputeMdtReconciliation_(1.00, 90), /MDT与维修时间相符/);
  assert.match(sandbox.recomputeMdtReconciliation_(1.00, 95), /多报异常/);
});

test('buildShiftRecordRow_ produces exact 24-column Shift_Records row', () => {
  const { sandbox } = createSandbox();
  const shortRow = Array.from(sandbox.buildShiftRecordRow_({
    date: '2026-12-14',
    workshop: 'TB2',
    machineType: 'HIM',
    machineNo: 'H2HTA317',
    shift: 'B班',
    category: '设备维修',
    status: '未解决/ Unsolved',
    problemDesc: '液压报警',
    processDesc: '检查比例阀',
    minutes: 120,
    repairer: '张三',
    directCause: '阀芯卡滞',
    suggestion: '清洗更换'
  }, '卢少辉', '20261215114500-B'));

  assert.equal(shortRow.length, 24);
  assert.equal(shortRow[0], '20261215114500-B');
  assert.equal(shortRow[1], 'B班');
  assert.equal(shortRow[2], 'H2HTA317');
  assert.equal(shortRow[5], '未解决/ Unsolved');
  assert.equal(shortRow[7], '120');
  assert.equal(shortRow[11], '2026/12/14');
  assert.equal(shortRow[13], '卢少辉');
  assert.equal(shortRow[14], 'TB2');
  assert.equal(shortRow[15], 'INJ');
  assert.equal(shortRow[19], '否');
  assert.equal(shortRow[20], '否');
  assert.equal(shortRow[22], '阀芯卡滞');
  assert.equal(shortRow[23], '清洗更换');

  const longRow = Array.from(sandbox.buildShiftRecordRow_({
    date: '2026-12-14',
    workshop: 'TB1',
    machineNo: 'H1HTA765',
    shift: 'C班',
    category: '模具维修',
    status: '已解决/ Solved',
    problemDesc: '卡模',
    processDesc: '拆模处理',
    minutes: 240
  }, '季勇', 'ID-2'));
  assert.equal(longRow[19], '');
});

test('submitUpdtTop5Backfill dual-writes Shift_Records and Sheet1 H/J and releases lock', () => {
  const { sandbox, shiftAppendedRows, sheetUpdates, getLockReleased } = createSandbox();

  const dataRes = JSON.parse(sandbox.getUpdtTop5BackfillData('卢少辉', ''));
  assert.equal(dataRes.ok, true);
  assert.equal(dataRes.targetDate, '2026-12-14');
  assert.equal(dataRes.rows.length, 2);

  const submitRes = JSON.parse(sandbox.submitUpdtTop5Backfill('卢少辉', {
    rowNumber: 3,
    date: '2026-12-14',
    workshop: 'TB2',
    machineType: 'HIM',
    machineNo: 'H2HTA317',
    shift: 'A班',
    category: '设备维修',
    status: '已解决/ Solved',
    problemDesc: '伺服报警停机',
    processDesc: '更换驱动器参数复位',
    minutes: 130,
    repairer: '李四'
  }));

  assert.equal(submitRes.ok, true);
  assert.equal(getLockReleased(), true);
  assert.equal(shiftAppendedRows.length, 1);
  assert.equal(shiftAppendedRows[0][11], '2026/12/14');
  assert.equal(shiftAppendedRows[0][13], '卢少辉');
  assert.equal(sheetUpdates.length, 2);
  assert.equal(sheetUpdates[0].row, 3);
  assert.equal(sheetUpdates[0].col, 8);
  assert.equal(sheetUpdates[0].val, '[A班][早班补录] 伺服报警停机 | 【设备维修】：更换驱动器参数复位 (维修130分钟)');
  assert.equal(sheetUpdates[1].row, 3);
  assert.equal(sheetUpdates[1].col, 10);
  assert.match(sheetUpdates[1].val, /系统 2\.33 小时 vs 交班合计 2\.17 小时/);
  assert.match(sheetUpdates[1].val, /MDT与维修时间相符/);
  assert.equal(submitRes.updatedRow.isLeak, false);
  assert.equal(submitRes.updatedRow.hasBackfill, true);
});

test('vm.Script syntax check passes for UpdtTop5BackfillBackend.js, UpdtTop5Backfill-js.html, and Navigation_js.html', () => {
  new vm.Script(backendCode, { filename: 'UpdtTop5BackfillBackend.js' });

  const pageJs = fs.readFileSync(new URL('./UpdtTop5Backfill-js.html', import.meta.url), 'utf8');
  new vm.Script(stripScriptWrapper(pageJs), { filename: 'UpdtTop5Backfill-js.html' });

  const navJs = fs.readFileSync(new URL('./Navigation_js.html', import.meta.url), 'utf8');
  new vm.Script(stripScriptWrapper(navJs), { filename: 'Navigation_js.html' });
});
