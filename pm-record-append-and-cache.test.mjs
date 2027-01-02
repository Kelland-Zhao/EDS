import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const codeSource = fs.readFileSync(new URL('./Code.js', import.meta.url), 'utf8');
const taskJsSource = fs.readFileSync(new URL('./PM_Task-js_1.0.html', import.meta.url), 'utf8');

function extractFunction(source, name) {
  const marker = `function ${name}(`;
  const start = source.indexOf(marker);
  assert.notEqual(start, -1, `Function ${name} not found`);
  let depth = 0;
  let started = false;
  for (let i = start; i < source.length; i++) {
    const ch = source[i];
    if (ch === '{') {
      depth++;
      started = true;
    } else if (ch === '}') {
      depth--;
      if (started && depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(`Unclosed function ${name}`);
}

function createMockSheet(initialRows, { hasFilter = false, name = 'PM_Records' } = {}) {
  const grid = initialRows.map(r => r.slice());
  let filterRemoved = false;
  let appendRowCalled = false;
  let filterObj = hasFilter ? { remove() { filterRemoved = true; filterObj = null; } } : null;

  return {
    _grid: grid,
    _wasFilterRemoved: () => filterRemoved,
    _wasAppendRowCalled: () => appendRowCalled,
    getName: () => name,
    getFilter: () => filterObj,
    getLastRow: () => grid.length,
    appendRow: () => { appendRowCalled = true; throw new Error('appendRow should not be called'); },
    getRange(row, col, numRows = 1, numCols = 1) {
      return {
        getValues() {
          const out = [];
          for (let r = 0; r < numRows; r++) {
            const line = grid[row - 1 + r] || [];
            const sliced = [];
            for (let c = 0; c < numCols; c++) {
              sliced.push(line[col - 1 + c] === undefined ? '' : line[col - 1 + c]);
            }
            out.push(sliced);
          }
          return out;
        },
        getValue() {
          const line = grid[row - 1] || [];
          return line[col - 1] === undefined ? '' : line[col - 1];
        },
        setValues(vals) {
          for (let r = 0; r < vals.length; r++) {
            const idx = row - 1 + r;
            while (grid.length <= idx) grid.push([]);
            for (let c = 0; c < vals[r].length; c++) {
              grid[idx][col - 1 + c] = vals[r][c];
            }
          }
        },
        setValue(v) {
          const idx = row - 1;
          while (grid.length <= idx) grid.push([]);
          grid[idx][col - 1] = v;
        },
      };
    },
  };
}

function buildSandbox(ws) {
  const removedKeys = [];
  const sandbox = {
    USE_MERGED_PM_SHEET: true,
    PM_RECORDS_SHEET_NAME: 'PM_Records',
    getPMSheet: () => ws,
    SpreadsheetApp: {
      openById: () => ({ getSheetByName: () => ws }),
      openByUrl: () => ({ getSheetByName: () => ws }),
    },
    Utilities: {
      formatDate: (d) => `${d.getUTCFullYear()}W01`,
    },
    CacheService: {
      getScriptCache: () => ({
        removeAll: (keys) => removedKeys.push(...keys),
        remove: (k) => removedKeys.push(k),
      }),
    },
    Logger: { log: () => {} },
    console,
    _removedKeys: removedKeys,
  };
  const fns = [
    'getPMPlanWeeklyCacheKey_',
    'invalidatePMPlanWeeklyCache_',
    'appendPMRecordRow_',
    'saveData_tasklist',
    'updateStartedPMTask',
    'updateTasklistForPM',
  ];
  const script = fns.map(name => extractFunction(codeSource, name)).join('\n\n');
  vm.runInNewContext(script, sandbox);
  return sandbox;
}

test('appendPMRecordRow_ removes filter, skips trailing empty rows, and writes 23 cols atomically', () => {
  const ws = createMockSheet([
    ['PM No.', 'PmStatus'],
    ['20260818P2HA6007', '进行中/ Ongoing', '5554628', '戴利', '2026-08-18', '', '', '', '', 'P2HA6007', '[]'],
    ['', ''],
    ['', ''],
  ], { hasFilter: true });
  const sb = buildSandbox(ws);

  const row11 = ['20270102H2HTA360', '进行中/ Ongoing', '10143224', '范朝锋', '2027-01-02', '2027-01-02', '08:13:13', '', '', 'H2HTA360', '[{"Task No":"HIM-01"}]'];
  const targetRow = sb.appendPMRecordRow_(ws, row11, true, 'INJ', 'TB2');

  assert.equal(targetRow, 3);
  assert.equal(ws._wasFilterRemoved(), true);
  assert.equal(ws._wasAppendRowCalled(), false);
  // Row 2 untouched
  assert.equal(ws._grid[1][21], undefined);
  assert.equal(ws._grid[1][22], undefined);
  // Row 3 has full 23 cols with V/W = INJ/TB2
  assert.equal(ws._grid[2][0], '20270102H2HTA360');
  assert.equal(ws._grid[2][21], 'INJ');
  assert.equal(ws._grid[2][22], 'TB2');
  assert.equal(ws._grid[2].length, 23);
});

test('saveData_tasklist(Start) writes new row safely with filter present and invalidates PM_Plan_weekly cache', () => {
  const ws = createMockSheet([
    ['PM No.', 'PmStatus'],
    ['20260818P2HA6007', '进行中/ Ongoing'],
  ], { hasFilter: true });
  const sb = buildSandbox(ws);

  const res = sb.saveData_tasklist({
    'PM No.': '20270102H2HTA360',
    'PmStatus': '进行中/ Ongoing',
    'Notification': '10143224',
    'PM People': '范朝锋',
    'Plan PM Date': '2027-01-02',
    'SatrtDate': '2027-01-02',
    'StartTime': '08:13:13',
    'EndDate': '',
    'EndTime': '',
    'Workcenter': 'H2HTA360',
    '任务明细': '[]',
    'SheetName': 'INJ-TB2',
    '工序': 'INJ',
    '车间': 'TB2',
    'Status': 'Start',
  }, null);

  assert.equal(res, '提交成功');
  assert.equal(ws._wasFilterRemoved(), true);
  assert.equal(ws._grid[2][0], '20270102H2HTA360');
  assert.equal(ws._grid[2][21], 'INJ');
  assert.equal(ws._grid[2][22], 'TB2');
  assert.ok(sb._removedKeys.length >= 1, 'should invalidate PM_Plan_weekly cache');
  assert.ok(sb._removedKeys.every(k => k.startsWith('PM_Plan_weekly_')));
});

test('updateStartedPMTask updates status and invalidates PM_Plan_weekly cache', () => {
  const ws = createMockSheet([
    ['PM No.', 'PmStatus'],
    ['20270102H2HTA360', '人员已分配 / Personnel Assigned'],
  ]);
  const sb = buildSandbox(ws);

  const res = sb.updateStartedPMTask({
    'PM No.': '20270102H2HTA360',
    'PmStatus': '进行中/ Ongoing',
    'Notification': '10143224',
    'PM People': '范朝锋',
    'SatrtDate': '2027-01-02',
    'StartTime': '08:13:13',
    '任务明细': '[]',
    'SheetName': 'INJ-TB2',
  });

  assert.equal(res, '更新成功');
  assert.equal(ws._grid[1][1], '进行中/ Ongoing');
  assert.ok(sb._removedKeys.length >= 1);
});

test('updateTasklistForPM writes new merged row with proc/wksp in cols 22/23 (V/W), not 12/13 (L/M)', () => {
  const ws = createMockSheet([['PM No.', 'PmStatus']], { hasFilter: true });
  const sb = buildSandbox(ws);

  const res = sb.updateTasklistForPM({
    pmNo: '20270102M1IM0107',
    sheetName: 'INJ-TB2',
    updatedTasklist: '[{"Task No":"TEMP-1"}]',
  });

  assert.equal(res, '新保养记录已创建，并添加了临时任务！');
  assert.equal(ws._grid[1][0], '20270102M1IM0107');
  assert.equal(ws._grid[1][11], '');
  assert.equal(ws._grid[1][12], '');
  assert.equal(ws._grid[1][21], 'INJ');
  assert.equal(ws._grid[1][22], 'TB2');
  assert.ok(sb._removedKeys.length >= 1);
});

test('PM_Task-js_1.0.html parses cleanly and only updates UI after server confirmation', () => {
  const stripped = taskJsSource.replace(/^\uFEFF/, '').replace(/^\s*<script[^>]*>/i, '').replace(/<\/script>\s*$/i, '');
  assert.doesNotThrow(() => new vm.Script(stripped));

  const fnIdx = stripped.indexOf('function applyPmStartedUI_()');
  const updateCallIdx = stripped.indexOf('.updateStartedPMTask(submissionData)');
  const submitCallIdx = stripped.indexOf('await dataSubmit(data)');
  assert.ok(fnIdx > 0, 'applyPmStartedUI_ helper should exist');
  assert.ok(updateCallIdx > fnIdx);
  assert.ok(submitCallIdx > fnIdx);

  // Confirm applyPmStartedUI_() is invoked only after response === "更新成功" and data_Submit_Result == '提交成功'
  const betweenStartAndIf = stripped.slice(fnIdx, stripped.indexOf("if (currentStatus.includes('人员已分配')"));
  assert.equal(betweenStartAndIf.includes('applyPmStartedUI_();'), false, 'must not call applyPmStartedUI_ before server call');
});
