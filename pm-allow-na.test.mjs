// EDS PM 保养任务受控 N/A（不适用）端到端单元测试
// 运行：node --test pm-allow-na.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

function extractFunction(src, name) {
  let start = src.indexOf(`function ${name}(`);
  if (start < 0) throw new Error(`${name} not found in source`);
  if (src.slice(start - 6, start) === 'async ') start -= 6;
  let depth = 0;
  for (let i = src.indexOf('{', start); i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}' && --depth === 0) return src.slice(start, i + 1);
  }
  throw new Error(`${name} braces not balanced`);
}

// ===== 加载前端函数 =====
const pmTaskSrc = fs.readFileSync(new URL('./PM_Task-js_1.0.html', import.meta.url), 'utf8');
const frontendNames = [
  'pmIsPdMYes_', 'pmLegacyDoneValue_', 'pmTaskDoneState_', 'pmTaskCheckboxState_',
  'pmPhotoRequired_', 'pmAllowNA_', 'pmIsNotApplicable_', 'pmNaReasonText_',
  'pmCollectNaTasks_', 'pmNaReviewHtml_', 'pmFormatNaConfirmSummary_',
  'pmPhotoSuccess_', 'pmTaskEndErrors_', 'pmTaskPayload_', 'pmMeasurementTotals_',
  'pmParsePoints_', 'pmParseLabels_', 'pmNumericValue_', 'pmAggregate_',
  'pmPointOutOfLimit_', 'pmInspectionResult_', 'pmMeasurementErrors_', 'pmMeasurementSummary_',
  'pmEscapeTaskHtml_', 'pmRenderTaskDescriptionCell_', 'pmRenderTaskStatusCell_',
  'pmRenderValueNotesCell_', 'pmRenderOperationCell_', 'pmApplyNaStateToRow_',
  'pmIsOperatorResource_', 'pmVerifyButtonEnabled_', 'pmVerifyCellHtml_', 'pmEscapeHtml_',
  'pmVerifyBadgeHtml_', 'pmHasVerify_', 'pmLatestVerifyRecord_',
  'findMissingMandatoryValueRows', 'checkPdMLimit', 'buildPdMRows_', 'PdMData_empty_or_not',
];
const fe = new Function(
  frontendNames.map((n) => extractFunction(pmTaskSrc, n)).join('\n') +
  '; return {' + frontendNames.join(',') + '};'
)();

// ===== 加载 PM_Common_js =====
const commonSrc = fs.readFileSync(new URL('./PM_Common_js.html', import.meta.url), 'utf8');
const commonNames = ['pmLegacyDoneValue_', 'pmTaskStatusLabel_', 'pmEscapeReportHtml_', 'pmMeasurementSummaryText_', 'pmMeasurementReportHtml_'];
const common = new Function(
  commonNames.map((n) => extractFunction(commonSrc, n)).join('\n') +
  '; return {' + commonNames.join(',') + '};'
)();

// ===== 加载后端 Code.js =====
const codeSrc = fs.readFileSync(new URL('./Code.js', import.meta.url), 'utf8');
const beGlobal = {};
{
  const vm = await import('node:vm');
  vm.runInNewContext(codeSrc, beGlobal);
}

function conditionalTieBarTask(overrides) {
  return Object.assign({
    'MachineType': '6AX',
    'Task No': '6AX-36 - PdM',
    'Resource': '技术员',
    'Task Description': '仅适用于关联主机为 FCS 的机台：使用大柱延伸仪测量四根锁模大柱的拉伸变形量',
    'PdM?': '是/ Yes',
    'Photo Required': 'Y',
    'Allow NA': 'Y',
    'Measurement Points': 'S1,S2,S3,S4',
    'Point Labels': 'S1=操作侧地侧;S2=操作侧天侧;S3=非操作侧天侧;S4=非操作侧地侧',
    'Measurement Unit': 'με',
    Logic: 'Out_of_range',
    'LL Limited': '',
    'HH Limited': '',
    taskStatus: false,
    notApplicable: true,
    naReason: '关联主机为 HIM（非 FCS），本项不适用',
    measurements: [],
    photos: [],
  }, overrides || {});
}

test('允许 N/A 且填写原因的任务在前后端结束校验中豁免测点与拍照', () => {
  const task = conditionalTieBarTask();
  assert.deepEqual(fe.pmTaskEndErrors_([task]), []);
  assert.deepEqual(Array.from(beGlobal.pmTaskEndErrors_([task])), []);
});

test('防篡改：Allow NA != Y 时伪造 notApplicable=true 被前后端同时拦截', () => {
  const forged = conditionalTieBarTask({ 'Task No': '6AX-08 - PdM', 'Allow NA': 'N' });
  const feErrs = fe.pmTaskEndErrors_([forged]);
  const beErrs = beGlobal.pmTaskEndErrors_([forged]);
  assert.ok(feErrs.some((e) => e.field === 'NA'));
  assert.ok(beErrs.some((e) => e.field === 'NA'));

  // 缺省 Allow NA 字段同样拦截
  const legacyForged = conditionalTieBarTask({ 'Task No': '6AX-08 - PdM', 'Allow NA': undefined });
  assert.ok(fe.pmTaskEndErrors_([legacyForged]).some((e) => e.field === 'NA'));
  assert.ok(beGlobal.pmTaskEndErrors_([legacyForged]).some((e) => e.field === 'NA'));
});

test('Allow NA = Y 但不适用原因为空时被前后端拦截', () => {
  const blank = conditionalTieBarTask({ naReason: '   ' });
  assert.ok(fe.pmTaskEndErrors_([blank]).some((e) => e.field === 'NAReason'));
  assert.ok(beGlobal.pmTaskEndErrors_([blank]).some((e) => e.field === 'NAReason'));
});

test('后端 saveData_tasklist(End) 对伪造 N/A 拒绝写表，合法 N/A 放行并清理测量结果', () => {
  const rows = [
    ['PM No.', 'PmStatus', 'Notification', 'PM People', 'Plan PM Date', 'SatrtDate', 'StartTime', 'EndDate', 'EndTime', 'Workcenter', '任务明细', 'TaskCount', 'UncheckedTasks', 'UncheckedCount', 'NonEmptyNotesTasks', 'NonEmptyNotesCount'],
    ['PM-NA-1', '进行中/ Ongoing', '', '', '', '', '', '', '', 'H2HTA956', '', '', '', '', '', ''],
  ];
  const writes = [];
  const ws = {
    getName: () => 'PM_Records',
    getLastRow: () => rows.length,
    getLastColumn: () => rows[0].length,
    getRange: (a, b, c, d) => ({
      getValues: () => rows.slice(a - 1, a - 1 + c).map((r) => r.slice(b - 1, b - 1 + d)),
      setValue: (v) => { writes.push([a, b, v]); rows[a - 1][b - 1] = v; },
    }),
  };
  beGlobal.SpreadsheetApp = { openById: () => ({ getSheetByName: (n) => n === 'PM_Records' ? ws : null }) };
  beGlobal.Utilities = { formatDate: () => '2026-11-28 16:30:00' };

  const badRes = beGlobal.saveData_tasklist({
    'PM No.': 'PM-NA-1', SheetName: 'INJ-TB2', Status: 'End',
    '任务明细': JSON.stringify([conditionalTieBarTask({ 'Allow NA': 'N' })]),
    EndDate: '2026-11-28', EndTime: '16:30:00',
  }, '33017/范朝锋');
  assert.equal(badRes.ok, false);
  assert.equal(badRes.code, 'MEASUREMENT_VALIDATION');
  assert.equal(writes.length, 0);

  const okTask = conditionalTieBarTask({ measurements: [{ point: 'S1', value: 0, unit: 'με' }] });
  const okRes = beGlobal.saveData_tasklist({
    'PM No.': 'PM-NA-1', SheetName: 'INJ-TB2', Status: 'End',
    '任务明细': JSON.stringify([okTask]),
    TaskCount: 1, UncheckedTasks: '[]', UncheckedCount: 0, NonEmptyNotesTasks: '[]', NonEmptyNotesCount: 0,
    PmStatus: '已完成/ Done', EndDate: '2026-11-28', EndTime: '16:30:00',
  }, '33017/范朝锋|N/A(1):6AX-36 - PdM(非FCS)');
  assert.equal(okRes, '提交成功');
  const saved = JSON.parse(rows[1][10]);
  assert.equal(saved[0].notApplicable, true);
  assert.equal(saved[0].taskStatus, false);
  assert.deepEqual(saved[0].measurements, []);
  assert.equal(saved[0].measurementTotal, undefined);
});

test('pmTaskPayload_ 标记 N/A 时强制清空完成状态、测点与照片并保留 Allow NA/naReason', () => {
  const payload = fe.pmTaskPayload_(
    conditionalTieBarTask({
      measurements: [{ point: 'S1', value: 0, unit: 'με' }],
      photos: [{ fileId: 'F1', name: 'x.jpg', status: 'success' }],
      image: '见文件夹',
    }),
    true,
    '随便填',
    [{ fileId: 'F1', name: 'x.jpg', status: 'success' }]
  );
  assert.equal(payload['Allow NA'], 'Y');
  assert.equal(payload.notApplicable, true);
  assert.equal(payload.naReason, '关联主机为 HIM（非 FCS），本项不适用');
  assert.equal(payload.taskStatus, false);
  assert.equal(payload['Task Status'], false);
  assert.equal(payload.valueAndNote, '');
  assert.deepEqual(payload.measurements, []);
  assert.deepEqual(payload.photos, []);
  assert.equal(payload.image, '无图片');
  assert.deepEqual(fe.pmMeasurementTotals_(conditionalTieBarTask()), {});
});

test('PdM 归集严格过滤 N/A 任务和显式未完成任务，即使残留 0 值也不写入', () => {
  const tasks = [
    conditionalTieBarTask({ measurements: [{ point: 'S1', value: 0, unit: 'με' }] }),
    { 'Task No': '6AX-09 - PdM', 'PdM?': '是/ Yes', taskStatus: false, measurements: [{ point: 'S1', value: 0, unit: '%' }] },
    { 'Task No': '6AX-08 - PdM', 'PdM?': '是/ Yes', taskStatus: true, measurements: [{ point: 'S1', value: 0.25, unit: '%' }] },
  ];
  const filtered = fe.PdMData_empty_or_not(tasks);
  assert.equal(filtered.PdMData.length, 1);
  assert.equal(filtered.PdMData[0]['Task No'], '6AX-08 - PdM');

  const pdmRows = fe.buildPdMRows_(tasks, 'PM-NA-1');
  assert.equal(pdmRows.length, 1);
  assert.equal(pdmRows[0].Record, '0.25');
});

test('执行页渲染：普通任务无 N/A 按钮；Allow NA=Y 有按钮；标为 N/A 后免填免拍且转义原因', () => {
  const normal = { 'Task No': '6AX-08 - PdM', 'Photo Required': 'Y', 'Allow NA': 'N', 'Task Description': '铁粉检测' };
  assert.ok(!fe.pmRenderTaskStatusCell_(normal, true, false).includes('pm-mark-na-btn'));
  assert.ok(!fe.pmRenderTaskDescriptionCell_(normal['Task Description'], normal).includes('允许 N/A'));

  const cond = conditionalTieBarTask({ notApplicable: false, naReason: '' });
  assert.ok(fe.pmRenderTaskStatusCell_(cond, true, false).includes('pm-mark-na-btn'));
  assert.ok(fe.pmRenderTaskDescriptionCell_(cond['Task Description'], cond).includes('允许 N/A'));

  const naRow = conditionalTieBarTask({ naReason: '非FCS <script>x</script>' });
  const statusHtml = fe.pmRenderTaskStatusCell_(naRow, true, false);
  assert.ok(statusHtml.includes('不适用 / N/A'));
  assert.ok(statusHtml.includes('pm-undo-na-btn'));
  assert.ok(statusHtml.includes('&lt;script&gt;'));
  assert.ok(!statusHtml.includes('<script>'));
  assert.ok(fe.pmRenderValueNotesCell_('', naRow, true).includes('不适用免填'));
  assert.ok(fe.pmRenderOperationCell_(naRow, true).includes('免拍照'));
  assert.ok(!fe.pmRenderTaskDescriptionCell_(naRow['Task Description'], naRow).includes('必须提交照片'));
});

test('验证状态列：技术员显示免验/Exempt，操作员标 N/A 后禁用验证按钮', () => {
  const techHtml = fe.pmVerifyCellHtml_({ Resource: '技术员', taskStatus: true }, null, 'PM-1');
  assert.ok(techHtml.includes('免验 / Exempt'));
  assert.ok(!techHtml.includes('不适用'));

  const opcNA = { Resource: '操作员/ OPC', 'Allow NA': 'Y', notApplicable: true, taskStatus: false };
  assert.equal(fe.pmVerifyButtonEnabled_(opcNA, 'PM-1'), false);
  const opcHtml = fe.pmVerifyCellHtml_(opcNA, null, 'PM-1');
  assert.ok(opcHtml.includes('任务不适用'));
  assert.ok(!opcHtml.includes('pm-verify-btn'));
});

test('pmApplyNaStateToRow_ 原地更新行数据不触发整行重绘，撤销后恢复普通态', () => {
  let redraws = 0;
  let dataSets = 0;
  const rowData = {
    'Task No': '6AX-36 - PdM',
    'Allow NA': 'Y',
    taskStatus: true,
    measurements: [{ point: 'S1', value: 0, unit: 'με' }],
    pendingPhoto: { name: 'a.jpg' },
    photos: [{ fileId: 'F1', status: 'success' }],
  };
  const fakeRow = {
    data(v) { if (arguments.length > 0) dataSets++; return rowData; },
    draw() { redraws++; },
    node() { return null; },
  };
  fe.pmApplyNaStateToRow_(fakeRow, true, '非 FCS 主机', true);
  assert.equal(dataSets, 0);
  assert.equal(redraws, 0);
  assert.equal(rowData.notApplicable, true);
  assert.equal(rowData.naReason, '非 FCS 主机');
  assert.equal(rowData.taskStatus, false);
  assert.deepEqual(rowData.measurements, []);
  assert.deepEqual(rowData.photos, []);
  assert.equal(rowData.pendingPhoto, undefined);

  fe.pmApplyNaStateToRow_(fakeRow, false, '', true);
  assert.equal(rowData.notApplicable, undefined);
  assert.equal(rowData.naReason, undefined);
});

test('PM Planner 复核汇总与确认字符串格式化正确并转义 HTML', () => {
  const naTasks = fe.pmCollectNaTasks_([
    { 'Task No': 'HIM-01', taskStatus: true },
    conditionalTieBarTask({ naReason: '主机为 HIM & <非FCS>' }),
  ]);
  assert.equal(naTasks.length, 1);
  const html = fe.pmNaReviewHtml_(naTasks);
  assert.ok(html.includes('6AX-36 - PdM'));
  assert.ok(html.includes('&amp; &lt;非FCS&gt;'));
  assert.ok(!html.includes('<非FCS>'));
  assert.equal(fe.pmFormatNaConfirmSummary_(naTasks), '|N/A(1):6AX-36 - PdM(主机为 HIM & <非FCS>)');
  assert.equal(fe.pmNaReviewHtml_([]), '');
  assert.equal(fe.pmFormatNaConfirmSummary_([]), '');
});

test('PM_Common_js 状态标签与报告摘要正确展示 N/A 及原因', () => {
  const naTask = conditionalTieBarTask({ naReason: '仅保养机械手' });
  assert.equal(common.pmTaskStatusLabel_(naTask), '不适用 / N/A');
  assert.equal(common.pmMeasurementSummaryText_(naTask), '不适用 / N/A：仅保养机械手');
  const html = common.pmMeasurementReportHtml_(naTask);
  assert.ok(html.includes('不适用原因 / N/A Reason: 仅保养机械手'));
});

test('findMissingMandatoryValueRows 跳过标记 N/A 的任务', () => {
  const missing = fe.findMissingMandatoryValueRows([
    { taskNo: '6AX-36 - PdM', checked: true, valueAndNote: '', notApplicable: true },
    { taskNo: 'PDM-01', checked: true, valueAndNote: '', notApplicable: false },
  ]);
  assert.equal(missing.length, 1);
  assert.equal(missing[0].taskNo, 'PDM-01');
});

test('人员分配展开原任务保留 Allow NA 字段，查询页合并显示 N/A 原因', () => {
  const paSrc = fs.readFileSync(new URL('./PersonnelAssignment_js.html', import.meta.url), 'utf8');
  assert.ok(paSrc.includes('...task'), '人员分配应展开原任务以保留 Allow NA');
  const rqSrc = fs.readFileSync(new URL('./PM_RecordQuery-js.html', import.meta.url), 'utf8');
  assert.ok(rqSrc.includes("'notApplicable'") && rqSrc.includes("'naReason'") && rqSrc.includes("'Allow NA'"));
});
