import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const backendCode = fs.readFileSync(new URL('./CycleLowLimitBackend.js', import.meta.url), 'utf8');

function createSandbox(overrides = {}) {
  const sentEmails = [];
  const trashedFiles = [];
  const createdFiles = [];
  const openedIds = [];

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
    USER_PERMISSION_SS_ID: 'PERM_SS',
    USER_PERMISSION_SHEET_NAME: 'userID',
    INJ_SDM_ADMIN_COL: 59,
    webIconUrl: 'https://example.com/icon.png',
    getReleaseWebPage: () => 'https://script.google.com/exec',
    render: (name, model) => ({
      setTitle: () => ({ setFaviconUrl: () => ({ name, model }) })
    }),
    Session: {
      getActiveUser: () => ({ getEmail: () => overrides.activeEmail ?? 'engineer@colpal.com' }),
      getScriptTimeZone: () => 'Asia/Shanghai'
    },
    Utilities: {
      formatDate: (_d, _tz, fmt) => fmt === 'yyyy-MM-dd' ? '2026-12-08' : '2026-12-08 10:00:00',
      newBlob: (bytes, mime, name) => ({ bytes, mime, name, setName: () => {} }),
      base64Decode: (s) => Buffer.from(s, 'base64'),
      base64Encode: (b) => Buffer.from(b).toString('base64')
    },
    LockService: {
      getScriptLock: () => ({ waitLock: () => {}, releaseLock: () => {} })
    },
    GmailApp: {
      sendEmail: (to, subject, _body, opts) => {
        sentEmails.push({ to, subject, htmlBody: opts?.htmlBody || '' });
      }
    },
    MailApp: {
      sendEmail: () => {}
    },
    DriveApp: {
      getFolderById: (id) => ({
        createFile: (blob) => {
          const fid = 'FILE_' + (createdFiles.length + 1);
          const f = {
            id: fid,
            folderId: id,
            name: blob.name || 'file',
            getId: () => fid,
            getUrl: () => 'https://drive.google.com/file/d/' + fid + '/view'
          };
          createdFiles.push(f);
          return f;
        }
      }),
      getFileById: (id) => ({
        setTrashed: (v) => { if (v) trashedFiles.push(id); },
        getBlob: () => ({ getContentType: () => 'image/jpeg', getBytes: () => Buffer.from('img') })
      })
    },
    generateFailureReportPDF_: (data) => {
      let name = '';
      return {
        setName: (n) => { name = n; },
        get name() { return name; },
        data
      };
    },
    SpreadsheetApp: {
      openById: (id) => {
        openedIds.push(id);
        return overrides.ssMap?.[id] || { getSheetByName: () => null };
      }
    },
    _sentEmails: sentEmails,
    _trashedFiles: trashedFiles,
    _createdFiles: createdFiles,
    _openedIds: openedIds
  };

  vm.createContext(sandbox);
  vm.runInContext(backendCode, sandbox);
  return sandbox;
}

test('parseCycle20MoldValues_ 正确解析连续20模实际值与偏差', () => {
  const sb = createSandbox();
  const res = sb.parseCycle20MoldValues_(
    '43.9, 43.88, 43.95, 44.01',
    '-0.1, -0.12, -0.05, 0.01'
  );
  assert.equal(res.actuals.length, 4);
  assert.equal(res.minActual, 43.88);
  assert.equal(res.maxActual, 44.01);
  assert.equal(res.minDiff, -0.12);
});

test('computeCycleLowLimitOverdue_ 准确计算3天响应超期与CAPA计划逾期', () => {
  const sb = createSandbox();
  // 12-04 报警，今天 12-08（差4天 > 3）且待处理 => 响应超期
  const r1 = sb.computeCycleLowLimitOverdue_('2026-12-04', '待处理', '', '否', '2026-12-08', 3);
  assert.equal(r1.daysSinceAlarm, 4);
  assert.equal(r1.responseOverdue, true);
  assert.equal(r1.capaOverdue, false);

  // 恰好3天 => 不超期
  const r2 = sb.computeCycleLowLimitOverdue_('2026-12-05', '待处理', '', '否', '2026-12-08', 3);
  assert.equal(r2.responseOverdue, false);

  // 已关闭但 CAPA 未完成且超期 => capaOverdue = true
  const r3 = sb.computeCycleLowLimitOverdue_('2026-12-01', '已关闭', '2026-12-06', '否', '2026-12-08', 3);
  assert.equal(r3.responseOverdue, false);
  assert.equal(r3.capaOverdue, true);

  // 已关闭且 CAPA 已完成 => capaOverdue = false
  const r4 = sb.computeCycleLowLimitOverdue_('2026-12-01', '已关闭', '2026-12-06', '是', '2026-12-08', 3);
  assert.equal(r4.capaOverdue, false);
});

test('validateCycleLowLimitSubmission_ 对 Equipment 强校验 CAPA 与 5-Why', () => {
  const sb = createSandbox();
  // 缺 CAPA 计划完成日期 => 拦截
  const bad1 = sb.validateCycleLowLimitSubmission_('Equipment', {
    alarmId: 'CT_1',
    rr: 'Equipment',
    rcaCategory: '设备故障',
    rca_json: JSON.stringify({
      columns: [{ id: 'c1', type: '技术系统', rootCause: '机 / Machine' }],
      rows: [['阀门老化'], [''], [''], [''], ['']]
    }),
    pa: [{ type: '长期措施', pa_plan: '更换阀门', pa_who: '张三', pa_when: '', pa_verifier: '李四', pa_verifier_when: '2026-12-20' }]
  });
  assert.equal(bad1.valid, false);
  assert.ok(bad1.errors.length >= 1);

  // 完整填写 => 通过
  const ok1 = sb.validateCycleLowLimitSubmission_('Equipment', {
    alarmId: 'CT_1',
    rr: 'Equipment',
    rcaCategory: '设备故障',
    rca_json: JSON.stringify({
      columns: [{ id: 'c1', type: '技术系统', rootCause: '机 / Machine' }],
      rows: [['阀门老化'], [''], [''], [''], ['']]
    }),
    pa: [{ type: '长期措施', pa_plan: '更换阀门', pa_who: '张三', pa_when: '2026-12-15', pa_verifier: '李四', pa_verifier_when: '2026-12-20' }]
  });
  assert.equal(ok1.valid, true);
});

test('validateCycleLowLimitSubmission_ 对 Simple 模式校验非 Equipment 与必填说明', () => {
  const sb = createSandbox();
  const rejectEq = sb.validateCycleLowLimitSubmission_('Simple', {
    alarmId: 'CT_2', rr: 'Equipment', rcaCategory: '设备故障', simpleNote: '测试'
  });
  assert.equal(rejectEq.valid, false);

  const okSimple = sb.validateCycleLowLimitSubmission_('Simple', {
    alarmId: 'CT_2', rr: '非最新标准', rcaCategory: '转规格调试报警', simpleNote: '标准已更新至29s'
  });
  assert.equal(okSimple.valid, true);
});

test('extractCycleLowLimitCapaSummary_ 提取多条CAPA最晚计划日期与责任人', () => {
  const sb = createSandbox();
  const summary = sb.extractCycleLowLimitCapaSummary_({
    analyst: '王五【wang@colpal.com】',
    pa: [
      { type: '短期围堵', pa_plan: '检查冷却水阀', pa_who: '张三【zhang@colpal.com】', pa_when: '2026-12-10' },
      { type: '长期预防', pa_plan: '增加PM点检项', pa_who: '李四【li@colpal.com】', pa_when: '2026-12-25' }
    ]
  });
  assert.equal(summary.capaCount, 2);
  assert.equal(summary.planDueDate, '2026-12-25');
  assert.equal(summary.owner, '张三, 李四');
  assert.ok(summary.actionSummary.includes('检查冷却水阀') && summary.actionSummary.includes('增加PM点检项'));
});

test('isCycleLowLimitReviewer_ 准确判定审核人名单与管理员权限', () => {
  const sb = createSandbox();
  assert.equal(sb.isCycleLowLimitReviewer_('KELLAND_ZHAO@colpal.com', ['kelland_zhao@colpal.com'], false), true);
  assert.equal(sb.isCycleLowLimitReviewer_('other@colpal.com', ['kelland_zhao@colpal.com'], true), true);
  assert.equal(sb.isCycleLowLimitReviewer_('other@colpal.com', ['kelland_zhao@colpal.com'], false), false);
});

test('appendCycleLowLimitAuditLog_ 安全追加审计日志', () => {
  const sb = createSandbox();
  const log1 = sb.appendCycleLowLimitAuditLog_('', { ts: '2026-12-08 09:00:00', actor: 'A', action: '提交', statusFrom: '待处理', statusTo: '待审核', note: 'n1' });
  const log2 = sb.appendCycleLowLimitAuditLog_(log1, { ts: '2026-12-08 10:00:00', actor: 'B', action: '通过', statusFrom: '待审核', statusTo: '已关闭', note: 'n2' });
  const arr = JSON.parse(log2);
  assert.equal(arr.length, 2);
  assert.equal(arr[1].statusTo, '已关闭');
});

test('端到端流程：Equipment 提交生成PDF不写Failure_Database、越权审核拦截、驳回重提PDF版本递增', () => {
  const qaRows = [
    ['报警编号','报警类型','车间','班次','日期','报警时间','产品名称','SKU','机台号','参数类型','实际值','标准值','差异','原因分析','解决措施','状态','跟进人','冻结原因','是否停机','处置'],
    ['CT_TEST01','IoT','TB1','3','2026-12-04','16:41:08','','C001','H1HTA660','周期','28.1, 28.2','29.0','-0.9, -0.8','其它','调机','正常','吴江峰','周期连续20模低于下限','是','']
  ];
  const cfgRows = [
    ['Key','Value','Description'],
    ['ReviewerEmails','kelland_zhao@colpal.com',''],
    ['RROptions','Equipment,非最新标准',''],
    ['ResponseOverdueDays','3',''],
    ['PdfFolderId','FOLDER_123','']
  ];
  const clRows = [
    ['AlarmID','RR','RCALink','RCACategory','Status','SimpleNote','ActionSummary','Owner','PlanDueDate','CapaDoneFlag','TemplateJSON','PdfFileId','PdfVersion','SubmittedBy','SubmittedAt','ReviewedBy','ReviewedAt','RejectReason','AuditLogJSON','UpdatedAt'],
    ['CT_TEST01','','','','待处理','','','','','否','','','','','','','','','[]','2026-12-07 22:50:00']
  ];
  const userRows = [
    ['CAT'],
    ['H'],
    ['','吴江峰','','','','','','','','wu@colpal.com','','','','','INJ'],
    ['','Kelland','','','','','','','','kelland_zhao@colpal.com','','','','','INJ']
  ];

  function makeSheet(table) {
    return {
      getLastColumn: () => table[0].length,
      getLastRow: () => table.length,
      getDataRange: () => ({ getDisplayValues: () => table, getValues: () => table }),
      getRange: (r, c, nr, nc) => ({
        getDisplayValues: () => table.slice(r - 1, r - 1 + nr).map(row => row.slice(c - 1, c - 1 + nc)),
        getValues: () => table.slice(r - 1, r - 1 + nr).map(row => row.slice(c - 1, c - 1 + nc)),
        setValues: (vals) => {
          for (let i = 0; i < nr; i++) {
            table[r - 1 + i] = vals[i].slice();
          }
        }
      }),
      appendRow: (row) => table.push(row)
    };
  }

  const ssMap = {
    '12cIXDb8HXrjnnohakO61Jwg0y7JliaLknX3awkFiYVA': {
      getSheetByName: (n) => {
        if (n === '班组QA记录表') return makeSheet(qaRows);
        if (n === 'EDS_Config') return makeSheet(cfgRows);
        if (n === 'EDS_Closeloop') return makeSheet(clRows);
        return null;
      }
    },
    'PERM_SS': {
      getSheetByName: (n) => n === 'userID' ? makeSheet(userRows) : null
    }
  };

  // 1. 工程师提交 Equipment 报告
  const sbEng = createSandbox({ activeEmail: 'wu@colpal.com', ssMap });
  const submitRes1 = JSON.parse(sbEng.submitCycleLowLimitRCA(JSON.stringify({
    alarmId: 'CT_TEST01',
    rr: 'Equipment',
    rcaCategory: '开关模不稳定',
    aem_no: 'H1HTA660',
    photo: 'data:image/jpeg;base64,AAAA',
    rca_json: JSON.stringify({
      columns: [{ id: 'c1', type: '技术系统', rootCause: '机 / Machine' }],
      rows: [['比例阀卡滞'], [''], [''], [''], ['']]
    }),
    pa: [{ type: '长期措施', pa_plan: '清洗比例阀', pa_who: '吴江峰【wu@colpal.com】', pa_when: '2026-12-18', pa_verifier: 'Kelland【kelland_zhao@colpal.com】', pa_verifier_when: '2026-12-20' }]
  })));

  assert.equal(submitRes1.success, true);
  assert.equal(submitRes1.status, '待审核');
  assert.ok(submitRes1.fileName.startsWith('[周期低下限]_'), 'PDF 文件名需带专属 Tag');
  assert.equal(sbEng._openedIds.includes('1YAPdZKVEOHgCGIJRQwWTQBmwaWIS4yd1SQKJJfRCtAU'), false, '严禁写入 Failure_Database');
  // 确认单元格内不含 base64 photo
  assert.equal(JSON.parse(clRows[1][10]).photo, undefined);
  assert.ok(JSON.parse(clRows[1][10])._photoFileId);
  assert.equal(clRows[1][12], '1');
  assert.equal(sbEng._sentEmails.length, 1);

  // 2. 非审核人越权审核 => 拦截
  const unauthRev = JSON.parse(sbEng.reviewCycleLowLimit('CT_TEST01', 'approve', '', '吴江峰', 'wu@colpal.com'));
  assert.equal(unauthRev.success, false);
  assert.ok(unauthRev.message.includes('无审核权限'));

  // 3. 审核人驳回 => 退回待处理 + 邮件通知提交人
  const sbRev = createSandbox({ activeEmail: 'kelland_zhao@colpal.com', ssMap });
  const rejRes = JSON.parse(sbRev.reviewCycleLowLimit('CT_TEST01', 'reject', '请补充比例阀型号', 'Kelland', 'kelland_zhao@colpal.com'));
  assert.equal(rejRes.success, true);
  assert.equal(rejRes.status, '待处理');
  assert.equal(clRows[1][17], '请补充比例阀型号');
  assert.equal(sbRev._sentEmails.length, 1);
  assert.equal(sbRev._sentEmails[0].to, 'wu@colpal.com');

  // 4. 工程师重提 => PDF 版本升至 v2 且回收旧 PDF
  const submitRes2 = JSON.parse(sbEng.submitCycleLowLimitRCA(JSON.stringify({
    alarmId: 'CT_TEST01',
    rr: 'Equipment',
    rcaCategory: '开关模不稳定',
    aem_no: 'H1HTA660',
    rca_json: JSON.stringify({
      columns: [{ id: 'c1', type: '技术系统', rootCause: '机 / Machine' }],
      rows: [['比例阀型号X卡滞'], [''], [''], [''], ['']]
    }),
    pa: [{ type: '长期措施', pa_plan: '更换比例阀X', pa_who: '吴江峰【wu@colpal.com】', pa_when: '2026-12-18', pa_verifier: 'Kelland【kelland_zhao@colpal.com】', pa_verifier_when: '2026-12-20' }]
  })));
  assert.equal(submitRes2.success, true);
  assert.equal(clRows[1][12], '2');
  assert.ok(sbEng._trashedFiles.length >= 1);

  // 5. 审核人通过（QA 处置仍为空，完全解耦）=> 已关闭
  const appRes = JSON.parse(sbRev.reviewCycleLowLimit('CT_TEST01', 'approve', '同意', 'Kelland', 'kelland_zhao@colpal.com'));
  assert.equal(appRes.success, true);
  assert.equal(appRes.status, '已关闭');
  assert.equal(clRows[1][4], '已关闭');
});

test('validateCycleLowLimitAssignment_ 拦截空责任人和已关闭报警', () => {
  const sb = createSandbox();
  assert.equal(sb.validateCycleLowLimitAssignment_('CT_1', '', '待处理').valid, false);
  assert.equal(sb.validateCycleLowLimitAssignment_('CT_1', '张三【z@colpal.com】', '已关闭').valid, false);
  assert.equal(sb.validateCycleLowLimitAssignment_('CT_1', '张三【z@colpal.com】', '待处理').valid, true);
  assert.equal(sb.validateCycleLowLimitAssignment_('CT_1', '张三【z@colpal.com】', '待审核').valid, true);
});

test('责任人分配流程：更新Owner列、发通知邮件、模板自动预填分析人', () => {
  const qaRows = [
    ['报警编号','报警类型','车间','班次','日期','报警时间','产品名称','SKU','机台号','参数类型','实际值','标准值','差异','原因分析','解决措施','状态','跟进人','冻结原因','是否停机','处置'],
    ['CT_ASSIGN1','IoT','TB2','1','2026-12-06','09:10:00','','C002','H2HTA652','周期','42.1, 42.3','44.0','-1.9, -1.7','其它','待查','关注','丁志伟','周期连续20模低于下限','否','']
  ];
  const cfgRows = [
    ['Key','Value','Description'],
    ['ReviewerEmails','kelland_zhao@colpal.com',''],
    ['RROptions','Equipment,非最新标准',''],
    ['ResponseOverdueDays','3',''],
    ['PdfFolderId','FOLDER_123','']
  ];
  const clRows = [
    ['AlarmID','RR','RCALink','RCACategory','Status','SimpleNote','ActionSummary','Owner','PlanDueDate','CapaDoneFlag','TemplateJSON','PdfFileId','PdfVersion','SubmittedBy','SubmittedAt','ReviewedBy','ReviewedAt','RejectReason','AuditLogJSON','UpdatedAt'],
    ['CT_ASSIGN1','','','','待处理','','','','','否','','','','','','','','','[]','2026-12-07 22:50:00']
  ];
  const userRows = [
    ['CAT'],
    ['H'],
    ['','卢少辉','','','','','','','','andy_lu@colpal.com','','','','','INJ'],
    ['','丁志伟','','','','','','','','ding@colpal.com','','','','','INJ']
  ];

  function makeSheet(table) {
    return {
      getLastColumn: () => table[0].length,
      getLastRow: () => table.length,
      getDataRange: () => ({ getDisplayValues: () => table, getValues: () => table }),
      getRange: (r, c, nr, nc) => ({
        getDisplayValues: () => table.slice(r - 1, r - 1 + nr).map(row => row.slice(c - 1, c - 1 + nc)),
        getValues: () => table.slice(r - 1, r - 1 + nr).map(row => row.slice(c - 1, c - 1 + nc)),
        setValues: (vals) => {
          for (let i = 0; i < nr; i++) table[r - 1 + i] = vals[i].slice();
        }
      }),
      appendRow: (row) => table.push(row)
    };
  }

  const ssMap = {
    '12cIXDb8HXrjnnohakO61Jwg0y7JliaLknX3awkFiYVA': {
      getSheetByName: (n) => {
        if (n === '班组QA记录表') return makeSheet(qaRows);
        if (n === 'EDS_Config') return makeSheet(cfgRows);
        if (n === 'EDS_Closeloop') return makeSheet(clRows);
        return null;
      }
    },
    'PERM_SS': {
      getSheetByName: (n) => n === 'userID' ? makeSheet(userRows) : null
    }
  };

  const sb = createSandbox({ activeEmail: 'andy_lu@colpal.com', ssMap });
  const assignRes = JSON.parse(sb.assignCycleLowLimitOwner('CT_ASSIGN1', '丁志伟【ding@colpal.com】', '请优先排查双机机械手同步', '卢少辉', 'andy_lu@colpal.com'));
  assert.equal(assignRes.success, true);
  assert.equal(assignRes.ownerName, '丁志伟');
  assert.equal(assignRes.emailed, true);
  assert.equal(clRows[1][7], '丁志伟【ding@colpal.com】');

  const logs = JSON.parse(clRows[1][18]);
  assert.equal(logs[logs.length - 1].action, '分配责任人');
  assert.equal(sb._sentEmails.length, 1);
  assert.equal(sb._sentEmails[0].to, 'ding@colpal.com');
  assert.ok(sb._sentEmails[0].htmlBody.includes('alarmId=CT_ASSIGN1'));

  // 打开模板时自动预填分析人
  const tplRes = JSON.parse(sb.getCycleLowLimitTemplateData('CT_ASSIGN1'));
  assert.equal(tplRes.success, true);
  assert.equal(tplRes.formData.analyst, '丁志伟【ding@colpal.com】');
});

test('身份识别优先级：EDS 传季勇时不被浏览器 Google 账号(赵阳)覆盖，无EDS身份时回退Google账号', () => {
  const userRows = [
    ['CAT'],
    ['H'],
    ['','赵阳','','','','','','','','kelland_zhao@colpal.com','','','','','INJ'],
    ['','季勇','','','','','','','','yong_ji@colpal.com','','','','','INJ']
  ];
  const ssMap = {
    'PERM_SS': {
      getSheetByName: (n) => n === 'userID' ? {
        getDataRange: () => ({ getValues: () => userRows })
      } : null
    }
  };
  const sb = createSandbox({ activeEmail: 'kelland_zhao@colpal.com', ssMap });
  const cfg = { reviewerEmails: ['kelland_zhao@colpal.com'] };

  // 1. 浏览器登着 kelland_zhao@colpal.com，但 EDS 传了 季勇 => 必须解析为 季勇（非审核人）
  const edsActor = sb.resolveCycleLowLimitActor_('季勇', '', cfg);
  assert.equal(edsActor.name, '季勇');
  assert.equal(edsActor.email, 'yong_ji@colpal.com');
  assert.equal(edsActor.isReviewer, false);

  // 2. 邮件直达未携带 EDS 身份 => 回退使用 Google 账号 kelland_zhao@colpal.com（审核人）
  const fallbackActor = sb.resolveCycleLowLimitActor_('', '', cfg);
  assert.equal(fallbackActor.name, '赵阳');
  assert.equal(fallbackActor.email, 'kelland_zhao@colpal.com');
  assert.equal(fallbackActor.isReviewer, true);
});
