// ============================================================
//  注塑周期低下限闭环管理后端 / Cycle Low-Limit Closeloop Backend
// ============================================================

var CYCLE_LOWLIMIT_SS_ID = '12cIXDb8HXrjnnohakO61Jwg0y7JliaLknX3awkFiYVA';
var CYCLE_LOWLIMIT_QA_SHEET = '班组QA记录表';
var CYCLE_LOWLIMIT_CLOSELOOP_SHEET = 'EDS_Closeloop';
var CYCLE_LOWLIMIT_CONFIG_SHEET = 'EDS_Config';
var CYCLE_LOWLIMIT_DEFAULT_PDF_FOLDER_ID = '1mMKiMFOzbpqB_V2iIQcIqF2o4ZyRRcNL';
var CYCLE_LOWLIMIT_HEADERS = [
  'AlarmID', 'RR', 'RCALink', 'RCACategory', 'Status',
  'SimpleNote', 'ActionSummary', 'Owner', 'PlanDueDate', 'CapaDoneFlag',
  'TemplateJSON', 'PdfFileId', 'PdfVersion', 'SubmittedBy', 'SubmittedAt',
  'ReviewedBy', 'ReviewedAt', 'RejectReason', 'AuditLogJSON', 'UpdatedAt'
];

// ==================== 纯辅助函数（支持 Node vm 单测） ====================

function normalizeCycleLowLimitHeader_(h) {
  return String(h || '').replace(/\r\n?/g, '\n').replace(/\s+/g, '').trim();
}

function buildCycleLowLimitHeaderMap_(headers) {
  var map = Object.create(null);
  (headers || []).forEach(function (h, idx) {
    var exact = String(h || '').replace(/\r\n?/g, '\n').trim();
    var norm = normalizeCycleLowLimitHeader_(h);
    if (exact && map[exact] === undefined) map[exact] = idx;
    if (norm && map[norm] === undefined) map[norm] = idx;
  });
  return map;
}

function getCycleLowLimitField_(row, headerMap, candidates) {
  for (var i = 0; i < candidates.length; i++) {
    var key = candidates[i];
    var idx = headerMap[key];
    if (idx === undefined) idx = headerMap[normalizeCycleLowLimitHeader_(key)];
    if (idx !== undefined) return row[idx] == null ? '' : String(row[idx]).trim();
  }
  return '';
}

function parseCycle20MoldValues_(actualStr, diffStr) {
  function parseList(str) {
    return String(str || '')
      .split(/[,，\s]+/)
      .map(function (s) { return s.trim(); })
      .filter(function (s) { return s !== ''; })
      .map(function (s) { return Number(s); })
      .filter(function (n) { return !isNaN(n) && isFinite(n); });
  }
  var actuals = parseList(actualStr);
  var diffs = parseList(diffStr);
  var minActual = actuals.length ? Math.min.apply(null, actuals) : null;
  var maxActual = actuals.length ? Math.max.apply(null, actuals) : null;
  var minDiff = diffs.length ? Math.min.apply(null, diffs) : null;
  return {
    actuals: actuals,
    diffs: diffs,
    minActual: minActual,
    maxActual: maxActual,
    minDiff: minDiff
  };
}

function parseCycleYmdUtcMs_(ymd) {
  var m = String(ymd || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

function computeCycleLowLimitOverdue_(alarmDateStr, status, planDueDateStr, capaDoneFlag, todayYmd, responseOverdueDays) {
  var threshold = Number(responseOverdueDays);
  if (isNaN(threshold) || threshold < 0) threshold = 3;

  var todayMs = parseCycleYmdUtcMs_(todayYmd);
  var alarmMs = parseCycleYmdUtcMs_(alarmDateStr);
  var daysSinceAlarm = (todayMs !== null && alarmMs !== null)
    ? Math.floor((todayMs - alarmMs) / 86400000)
    : null;

  var st = String(status || '').trim() || '待处理';
  var responseOverdue = (st === '待处理' && daysSinceAlarm !== null && daysSinceAlarm > threshold);

  var due = String(planDueDateStr || '').trim();
  var dueMs = parseCycleYmdUtcMs_(due);
  var doneFlag = String(capaDoneFlag || '').trim();
  var capaOverdue = (dueMs !== null && todayMs !== null && todayMs > dueMs && (st !== '已关闭' || doneFlag !== '是'));

  return {
    responseOverdue: responseOverdue,
    capaOverdue: capaOverdue,
    daysSinceAlarm: daysSinceAlarm
  };
}

function stripCycleDisplayEmail_(val) {
  return String(val || '').replace(/\s*【[^】]*】\s*$/, '').trim();
}

function extractCycleLowLimitCapaSummary_(templateData) {
  var data = templateData || {};
  var paList = Array.isArray(data.pa) ? data.pa : [];
  var summaries = [];
  var owners = [];
  var ownerSeen = Object.create(null);
  var latestDue = '';
  var capaCount = 0;

  paList.forEach(function (row) {
    if (!row) return;
    var plan = String(row.pa_plan || '').trim();
    var when = String(row.pa_when || '').trim();
    var who = stripCycleDisplayEmail_(row.pa_who || '');
    var type = String(row.type || 'CAPA').trim();
    if (!plan && !when) return;
    capaCount += 1;
    if (plan) {
      summaries.push('[' + type + '] ' + plan + (when ? ' (' + when + ')' : ''));
    }
    if (who && !ownerSeen[who]) {
      ownerSeen[who] = true;
      owners.push(who);
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(when) && (!latestDue || when > latestDue)) {
      latestDue = when;
    }
  });

  if (owners.length === 0 && data.analyst) {
    String(data.analyst).split(',').forEach(function (part) {
      var name = stripCycleDisplayEmail_(part);
      if (name && !ownerSeen[name]) {
        ownerSeen[name] = true;
        owners.push(name);
      }
    });
  }

  return {
    capaCount: capaCount,
    actionSummary: summaries.join('；'),
    owner: owners.join(', '),
    planDueDate: latestDue
  };
}

function validateCycleLowLimitSubmission_(mode, payload) {
  var errors = [];
  var p = payload || {};
  var alarmId = String(p.alarmId || p.case_code || '').trim();
  if (!alarmId) errors.push('缺少报警编号 (AlarmID)');

  if (mode === 'Equipment') {
    var rr = String(p.rr || 'Equipment').trim();
    if (rr !== 'Equipment') errors.push('R&R 必须为 Equipment');
    if (!String(p.rcaCategory || '').trim()) errors.push('请选择或填写 RCA 分类');

    var rcaObj = null;
    if (p.rca_json) {
      try {
        rcaObj = (typeof p.rca_json === 'string') ? JSON.parse(p.rca_json) : p.rca_json;
      } catch (e) {
        rcaObj = null;
      }
    }
    var hasWhyContent = false;
    var missingRootCause = false;
    if (rcaObj && Array.isArray(rcaObj.columns) && Array.isArray(rcaObj.rows)) {
      rcaObj.columns.forEach(function (col, colIdx) {
        var colHasText = rcaObj.rows.some(function (row) {
          return String((row && row[colIdx]) || '').trim() !== '';
        });
        if (colHasText) {
          hasWhyContent = true;
          if (!String((col && col.rootCause) || '').trim()) {
            missingRootCause = true;
          }
        }
      });
    }
    if (!hasWhyContent) errors.push('请至少填写 1 条 5-Why 根本原因分析');
    if (missingRootCause) errors.push('已填写 Why 分析的列必须选择 5M 根本原因');

    var paRows = Array.isArray(p.pa) ? p.pa : [];
    var completeCapa = 0;
    var incompleteCapaMsg = [];
    paRows.forEach(function (row, idx) {
      if (!row) return;
      var plan = String(row.pa_plan || '').trim();
      var who = String(row.pa_who || '').trim();
      var when = String(row.pa_when || '').trim();
      var verifier = String(row.pa_verifier || '').trim();
      var vwhen = String(row.pa_verifier_when || '').trim();
      if (!plan && !who && !when && !verifier && !vwhen) return;
      if (!plan || !who || !/^\d{4}-\d{2}-\d{2}$/.test(when) || !verifier || !vwhen) {
        incompleteCapaMsg.push('第' + (idx + 1) + '行 CAPA 需完整填写措施、责任人、计划完成日期(YYYY-MM-DD)、验证人与验证日期');
      } else {
        completeCapa += 1;
      }
    });
    if (incompleteCapaMsg.length > 0) errors = errors.concat(incompleteCapaMsg);
    if (completeCapa === 0) errors.push('R&R 为 Equipment 时必须至少完整填写 1 条 CAPA 改善措施及计划完成日期');
  } else if (mode === 'Simple') {
    var srr = String(p.rr || '').trim();
    if (!srr) errors.push('请选择 R&R 责任归属');
    if (srr === 'Equipment') errors.push('R&R 为 Equipment 时必须通过故障报告模板填写 5-Why 与 CAPA');
    if (!String(p.rcaCategory || '').trim()) errors.push('请选择或填写 RCA 分类');
    if (!String(p.simpleNote || '').trim()) errors.push('请填写原因与处理说明');
  } else {
    errors.push('未知提交模式: ' + mode);
  }

  return { valid: errors.length === 0, errors: errors };
}

function isCycleLowLimitReviewer_(userEmail, configEmails, isAdmin) {
  if (isAdmin === true) return true;
  var email = String(userEmail || '').trim().toLowerCase();
  if (!email) return false;
  var list = Array.isArray(configEmails)
    ? configEmails
    : String(configEmails || '').split(/[,;，；\s]+/);
  return list.some(function (item) {
    return String(item || '').trim().toLowerCase() === email;
  });
}

function appendCycleLowLimitAuditLog_(existingJson, entry) {
  var list = [];
  if (existingJson) {
    try {
      var parsed = (typeof existingJson === 'string') ? JSON.parse(existingJson) : existingJson;
      if (Array.isArray(parsed)) list = parsed;
    } catch (e) {
      list = [];
    }
  }
  list.push({
    ts: String((entry && entry.ts) || ''),
    actor: String((entry && entry.actor) || ''),
    action: String((entry && entry.action) || ''),
    statusFrom: String((entry && entry.statusFrom) || ''),
    statusTo: String((entry && entry.statusTo) || ''),
    note: String((entry && entry.note) || '')
  });
  return JSON.stringify(list);
}

function validateCycleLowLimitAssignment_(alarmId, ownerDisplay, currentStatus) {
  var errors = [];
  if (!String(alarmId || '').trim()) errors.push('缺少报警编号 (AlarmID)');
  if (!String(ownerDisplay || '').trim()) errors.push('请选择要分配的责任人');
  if (String(currentStatus || '').trim() === '已关闭') {
    errors.push('该报警已关闭，不可再分配或改派责任人');
  }
  return { valid: errors.length === 0, errors: errors };
}

function buildCycleLowLimitPreFill_(qaRow, existingCloseloopRow) {
  var qa = qaRow || {};
  var cl = existingCloseloopRow || {};
  var alarmId = String(qa.alarmId || cl.AlarmID || '').trim();
  var machineNo = String(qa.machineNo || '').trim();
  var workshop = String(qa.workshop || '').trim();
  var shift = String(qa.shift || '').trim();
  var alarmDate = String(qa.date || '').trim();
  var alarmTime = String(qa.alarmTime || '').trim();
  var sku = String(qa.sku || '').trim();
  var productName = String(qa.productName || '').trim();
  var standardVal = String(qa.standardVal || '').trim();
  var parsed20 = parseCycle20MoldValues_(qa.actualStr, qa.diffStr);

  var alarmMeta = {
    alarmId: alarmId,
    workshop: workshop,
    shift: shift,
    date: alarmDate,
    alarmTime: alarmTime,
    machineNo: machineNo,
    sku: sku,
    productName: productName,
    standardVal: standardVal,
    minActual: parsed20.minActual,
    maxActual: parsed20.maxActual,
    minDiff: parsed20.minDiff,
    freezeReason: String(qa.freezeReason || '').trim(),
    onSiteCause: String(qa.onSiteCause || '').trim(),
    onSiteAction: String(qa.onSiteAction || '').trim(),
    follower: String(qa.follower || '').trim()
  };

  if (cl.TemplateJSON) {
    try {
      var saved = JSON.parse(cl.TemplateJSON);
      if (saved && typeof saved === 'object') {
        saved.case_code = saved.case_code || alarmId;
        saved.aem_no = saved.aem_no || machineNo;
        return {
          mode: 'edit',
          formData: saved,
          rr: cl.RR || 'Equipment',
          rcaCategory: cl.RCACategory || '',
          rejectReason: cl.RejectReason || '',
          alarmMeta: alarmMeta
        };
      }
    } catch (e) {
      // fall through to prefill
    }
  }

  var prodLabel = [sku, productName].filter(Boolean).join(' / ') || '未记录产品/SKU';
  var minActualText = parsed20.minActual !== null ? String(parsed20.minActual) + 's' : '-';
  var minDiffText = parsed20.minDiff !== null ? String(parsed20.minDiff) + 's' : '-';
  var troubleLines = [
    '【注塑周期低下限报警】报警编号：' + alarmId + '（' + (qa.freezeReason || '周期连续20模低于下限') + '）',
    '标准周期：' + (standardVal || '-') + 's；连续20模最低周期：' + minActualText + '（最大负偏差：' + minDiffText + '）',
    '班组现场初步原因：' + (qa.onSiteCause || '未填') + '；现场措施：' + (qa.onSiteAction || '未填')
  ];

  var assignedOwner = String(cl.Owner || '').trim();
  return {
    mode: 'new',
    formData: {
      case_code: alarmId,
      aem_no: machineNo,
      present_status: qa.isStopped === '是' ? '已停机' : '运行中',
      time_used: '0',
      analyst: assignedOwner || '',
      what: prodLabel,
      when: [alarmDate, shift ? shift + '班' : '', alarmTime].filter(Boolean).join(' '),
      where: [workshop, machineNo].filter(Boolean).join(' / '),
      pdesc_who: qa.follower || assignedOwner || '',
      trouble_desc: troubleLines.join('\n')
    },
    rr: cl.RR || 'Equipment',
    rcaCategory: cl.RCACategory || '',
    rejectReason: cl.RejectReason || '',
    alarmMeta: alarmMeta
  };
}

// ==================== 服务端配置与权限 ====================

function getCycleLowLimitConfig_(ss) {
  var defaults = {
    reviewerEmails: ['kelland_zhao@colpal.com'],
    rrOptions: ['Equipment', '非最新标准'],
    rcaCategories: [
      '机器调试', '转规格调试报警', '单双机/单双色生产模式', '物料切换',
      '电脑重启程序未生效', '未及时做首件', 'Full opera系统问题',
      '工艺选择错误', '开关模不稳定', '储料时间波动', 'IoT故障', '设备故障'
    ],
    responseOverdueDays: 3,
    pdfFolderId: CYCLE_LOWLIMIT_DEFAULT_PDF_FOLDER_ID
  };

  try {
    var ws = ss.getSheetByName(CYCLE_LOWLIMIT_CONFIG_SHEET);
    if (!ws) return defaults;
    var values = ws.getDataRange().getDisplayValues();
    if (values.length < 2) return defaults;
    var kv = Object.create(null);
    for (var i = 1; i < values.length; i++) {
      var k = String(values[i][0] || '').trim();
      var v = String(values[i][1] || '').trim();
      if (k) kv[k] = v;
    }
    if (kv.ReviewerEmails) {
      defaults.reviewerEmails = kv.ReviewerEmails.split(/[,;，；\s]+/).map(function (s) { return s.trim().toLowerCase(); }).filter(Boolean);
    }
    if (kv.RROptions) {
      defaults.rrOptions = kv.RROptions.split(/[,，]/).map(function (s) { return s.trim(); }).filter(Boolean);
    }
    if (kv.RCACategories) {
      defaults.rcaCategories = kv.RCACategories.split(/[,，]/).map(function (s) { return s.trim(); }).filter(Boolean);
    }
    if (kv.ResponseOverdueDays && !isNaN(Number(kv.ResponseOverdueDays))) {
      defaults.responseOverdueDays = Number(kv.ResponseOverdueDays);
    }
    if (kv.PdfFolderId) {
      defaults.pdfFolderId = kv.PdfFolderId;
    }
  } catch (e) {
    console.warn('getCycleLowLimitConfig_ fallback to defaults:', e);
  }
  return defaults;
}

function resolveCycleLowLimitActor_(userName, userEmail, config) {
  var reqEmail = String(userEmail || '').trim().toLowerCase();
  var reqName = String(userName || '').trim();
  var hasExplicitIdentity = Boolean(reqName || reqEmail);
  var activeEmail = '';
  if (!hasExplicitIdentity) {
    try {
      activeEmail = String(Session.getActiveUser().getEmail() || '').trim().toLowerCase();
    } catch (e) {
      activeEmail = '';
    }
  }

  var resolved = {
    name: reqName,
    email: hasExplicitIdentity ? reqEmail : activeEmail,
    process: '',
    isAdmin: false,
    isReviewer: false,
    canSubmit: false
  };

  try {
    var ws = SpreadsheetApp.openById(USER_PERMISSION_SS_ID).getSheetByName(USER_PERMISSION_SHEET_NAME);
    if (ws) {
      var values = ws.getDataRange().getValues();
      for (var i = 2; i < values.length; i++) {
        var rowName = String(values[i][1] || '').trim();
        var rowEmail = String(values[i][9] || '').trim().toLowerCase();
        var rowProcess = String(values[i][14] || '').trim().toUpperCase();
        var adminVal = String(values[i][INJ_SDM_ADMIN_COL] || '').trim();
        var matched = hasExplicitIdentity
          ? ((reqEmail && rowEmail === reqEmail) || (reqName && rowName === reqName))
          : (activeEmail && rowEmail === activeEmail);
        if (matched) {
          resolved.name = rowName || resolved.name;
          resolved.email = rowEmail || resolved.email;
          resolved.process = (rowProcess === 'IM') ? 'INJ' : rowProcess;
          resolved.isAdmin = (resolved.process === 'INJ' && adminVal === '管理员');
          resolved.canSubmit = true;
          break;
        }
      }
    }
  } catch (e) {
    console.warn('resolveCycleLowLimitActor_ user lookup failed:', e);
  }

  if (resolved.email || resolved.name) {
    resolved.canSubmit = true;
  }
  resolved.isReviewer = isCycleLowLimitReviewer_(resolved.email, (config && config.reviewerEmails) || [], resolved.isAdmin);
  if (resolved.isReviewer) resolved.canSubmit = true;
  return resolved;
}

function getCycleLowLimitAssignableUsers_() {
  var list = [];
  var seen = Object.create(null);
  var allList = [];
  var allSeen = Object.create(null);
  try {
    var ws = SpreadsheetApp.openById(USER_PERMISSION_SS_ID).getSheetByName(USER_PERMISSION_SHEET_NAME);
    if (!ws) return list;
    var values = ws.getDataRange().getValues();
    for (var i = 2; i < values.length; i++) {
      var name = String(values[i][1] || '').trim();
      var email = String(values[i][9] || '').trim();
      var proc = String(values[i][14] || '').trim().toUpperCase();
      if (!name) continue;
      var display = email ? (name + '【' + email + '】') : name;
      var item = { name: name, email: email, display: display, process: proc };
      if (!allSeen[display]) {
        allSeen[display] = true;
        allList.push(item);
      }
      if ((proc === 'IM' || proc === 'INJ') && !seen[display]) {
        seen[display] = true;
        list.push(item);
      }
    }
  } catch (e) {
    console.warn('getCycleLowLimitAssignableUsers_ error:', e);
  }
  var out = list.length > 0 ? list : allList;
  out.sort(function (a, b) {
    return a.name.localeCompare(b.name, 'zh-CN');
  });
  return out;
}

function findCycleLowLimitEmailByName_(nameOrDisplay) {
  var raw = String(nameOrDisplay || '').trim();
  if (!raw) return '';
  var bracketMatch = raw.match(/【([^】]+)】/);
  if (bracketMatch) return bracketMatch[1].trim().toLowerCase();
  if (raw.indexOf('@') !== -1) return raw.toLowerCase();

  try {
    var ws = SpreadsheetApp.openById(USER_PERMISSION_SS_ID).getSheetByName(USER_PERMISSION_SHEET_NAME);
    if (!ws) return '';
    var values = ws.getDataRange().getValues();
    for (var i = 2; i < values.length; i++) {
      var rowName = String(values[i][1] || '').trim();
      var rowEmail = String(values[i][9] || '').trim().toLowerCase();
      if (rowName === raw && rowEmail) return rowEmail;
    }
  } catch (e) {
    console.warn('findCycleLowLimitEmailByName_ error:', e);
  }
  return '';
}

function sendCycleLowLimitEmail_(toEmails, subject, htmlBody) {
  var list = (Array.isArray(toEmails) ? toEmails : [toEmails])
    .map(function (s) { return String(s || '').trim(); })
    .filter(function (s) { return s && s.indexOf('@') !== -1; });
  var unique = [];
  var seen = Object.create(null);
  list.forEach(function (em) {
    var low = em.toLowerCase();
    if (!seen[low]) { seen[low] = true; unique.push(em); }
  });
  if (unique.length === 0) return false;
  var to = unique.join(',');
  try {
    GmailApp.sendEmail(to, subject, '', { htmlBody: htmlBody });
    return true;
  } catch (e1) {
    try {
      MailApp.sendEmail({ to: to, subject: subject, htmlBody: htmlBody });
      return true;
    } catch (e2) {
      console.error('sendCycleLowLimitEmail_ failed:', e1, e2);
      return false;
    }
  }
}

// ==================== 数据读取与合并 ====================

function readCycleLowLimitQARows_(ss) {
  var ws = ss.getSheetByName(CYCLE_LOWLIMIT_QA_SHEET);
  if (!ws) throw new Error('未找到工作表: ' + CYCLE_LOWLIMIT_QA_SHEET);
  var values = ws.getDataRange().getDisplayValues();
  if (values.length < 2) return [];
  var hMap = buildCycleLowLimitHeaderMap_(values[0]);
  var rows = [];
  for (var i = 1; i < values.length; i++) {
    var r = values[i];
    var alarmId = getCycleLowLimitField_(r, hMap, ['报警编号']);
    if (!alarmId) continue;
    var actualStr = getCycleLowLimitField_(r, hMap, ['实际值']);
    var diffStr = getCycleLowLimitField_(r, hMap, ['差异']);
    var parsed20 = parseCycle20MoldValues_(actualStr, diffStr);
    rows.push({
      alarmId: alarmId,
      alarmType: getCycleLowLimitField_(r, hMap, ['报警类型']),
      workshop: getCycleLowLimitField_(r, hMap, ['车间']),
      shift: getCycleLowLimitField_(r, hMap, ['班次']),
      date: getCycleLowLimitField_(r, hMap, ['日期']),
      alarmTime: getCycleLowLimitField_(r, hMap, ['报警时间']),
      productName: getCycleLowLimitField_(r, hMap, ['产品名称']),
      sku: getCycleLowLimitField_(r, hMap, ['SKU']),
      machineNo: getCycleLowLimitField_(r, hMap, ['机台号']),
      paramType: getCycleLowLimitField_(r, hMap, ['参数类型']),
      actualStr: actualStr,
      standardVal: getCycleLowLimitField_(r, hMap, ['标准值']),
      diffStr: diffStr,
      cycle3Axis: getCycleLowLimitField_(r, hMap, ['成型周期\n（仅限三轴）', '成型周期（仅限三轴）']),
      onSiteCause: getCycleLowLimitField_(r, hMap, ['原因分析']),
      onSiteAction: getCycleLowLimitField_(r, hMap, ['解决措施']),
      onSiteStatus: getCycleLowLimitField_(r, hMap, ['状态']),
      follower: getCycleLowLimitField_(r, hMap, ['跟进人']),
      remark: getCycleLowLimitField_(r, hMap, ['备注']),
      sentFlag: getCycleLowLimitField_(r, hMap, ['是否发送']),
      freezeReason: getCycleLowLimitField_(r, hMap, ['冻结原因']),
      estQuarantineQty: getCycleLowLimitField_(r, hMap, ['预估隔离数量\n(支)', '预估隔离数量(支)', '预估隔离数量（支）']),
      stopTime: getCycleLowLimitField_(r, hMap, ['停机时间\nYYYY-MM-DD HH:mm:ss', '停机时间']),
      isStopped: getCycleLowLimitField_(r, hMap, ['是否停机']),
      actualQuarantineQty: getCycleLowLimitField_(r, hMap, ['实际隔离数量（支）', '实际隔离数量(支)']),
      inspectQty: getCycleLowLimitField_(r, hMap, ['外观抽检数量']),
      inspectAppearance: getCycleLowLimitField_(r, hMap, ['检验结果-外观']),
      inspectPhysical: getCycleLowLimitField_(r, hMap, ['检验结果-物理性能(6支)', '检验结果-物理性能（6支）']),
      inspector: getCycleLowLimitField_(r, hMap, ['检验人']),
      qaDisposition: getCycleLowLimitField_(r, hMap, ['处置']),
      actualList: parsed20.actuals,
      diffList: parsed20.diffs,
      minActual: parsed20.minActual,
      maxActual: parsed20.maxActual,
      minDiff: parsed20.minDiff
    });
  }
  return rows;
}

function readCycleLowLimitCloseloopMap_(ss) {
  var ws = ss.getSheetByName(CYCLE_LOWLIMIT_CLOSELOOP_SHEET);
  var map = Object.create(null);
  if (!ws) return { ws: null, hMap: null, map: map };
  var values = ws.getDataRange().getDisplayValues();
  if (values.length < 1) return { ws: ws, hMap: null, map: map };
  var hMap = buildCycleLowLimitHeaderMap_(values[0]);
  for (var i = 1; i < values.length; i++) {
    var r = values[i];
    var alarmId = getCycleLowLimitField_(r, hMap, ['AlarmID']);
    if (!alarmId) continue;
    var obj = { _rowIndex: i + 1 };
    CYCLE_LOWLIMIT_HEADERS.forEach(function (col) {
      obj[col] = getCycleLowLimitField_(r, hMap, [col]);
    });
    map[alarmId] = obj;
  }
  return { ws: ws, hMap: hMap, map: map };
}

function ensureCycleLowLimitCloseloopSheet_(ss) {
  var ws = ss.getSheetByName(CYCLE_LOWLIMIT_CLOSELOOP_SHEET);
  if (!ws) {
    ws = ss.insertSheet(CYCLE_LOWLIMIT_CLOSELOOP_SHEET);
    ws.getRange(1, 1, 1, CYCLE_LOWLIMIT_HEADERS.length).setValues([CYCLE_LOWLIMIT_HEADERS]);
  }
  return ws;
}

function upsertCycleLowLimitRow_(ws, hMap, existingRow, rowObj) {
  var headerMap = hMap || buildCycleLowLimitHeaderMap_(ws.getRange(1, 1, 1, ws.getLastColumn()).getDisplayValues()[0]);
  var rowIndex = existingRow && existingRow._rowIndex ? existingRow._rowIndex : -1;
  var values = CYCLE_LOWLIMIT_HEADERS.map(function (col) {
    return rowObj[col] != null ? rowObj[col] : '';
  });

  if (rowIndex > 1) {
    // 按表头索引写入，避免列顺序调整错位
    var maxCol = Math.max(ws.getLastColumn(), CYCLE_LOWLIMIT_HEADERS.length);
    var existingArr = ws.getRange(rowIndex, 1, 1, maxCol).getValues()[0];
    CYCLE_LOWLIMIT_HEADERS.forEach(function (col) {
      var idx = headerMap[col];
      if (idx !== undefined) {
        existingArr[idx] = rowObj[col] != null ? rowObj[col] : '';
      }
    });
    ws.getRange(rowIndex, 1, 1, maxCol).setValues([existingArr]);
    return rowIndex;
  } else {
    var targetArr = new Array(CYCLE_LOWLIMIT_HEADERS.length).fill('');
    CYCLE_LOWLIMIT_HEADERS.forEach(function (col, i) {
      var idx = headerMap[col] !== undefined ? headerMap[col] : i;
      targetArr[idx] = values[i];
    });
    ws.appendRow(targetArr);
    return ws.getLastRow();
  }
}

function getCycleLowLimitInitData(userName, userEmail) {
  try {
    var ss = SpreadsheetApp.openById(CYCLE_LOWLIMIT_SS_ID);
    var config = getCycleLowLimitConfig_(ss);
    var actor = resolveCycleLowLimitActor_(userName, userEmail, config);
    var qaRows = readCycleLowLimitQARows_(ss);
    var clInfo = readCycleLowLimitCloseloopMap_(ss);
    var tz = Session.getScriptTimeZone() || 'Asia/Shanghai';
    var todayYmd = Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd');

    var kpi = {
      total: 0,
      pending: 0,
      pendingReview: 0,
      closed: 0,
      responseOverdue: 0,
      capaOverdue: 0,
      qaUndisposed: 0
    };

    var records = qaRows.map(function (qa) {
      var cl = clInfo.map[qa.alarmId] || {};
      var status = cl.Status || '待处理';
      var rr = cl.RR || '';
      var rcaLink = cl.RCALink || '';
      var rcaCategory = cl.RCACategory || '';
      var planDueDate = cl.PlanDueDate || '';
      var capaDoneFlag = cl.CapaDoneFlag || (status === '已关闭' ? '是' : '否');
      var overdue = computeCycleLowLimitOverdue_(qa.date, status, planDueDate, capaDoneFlag, todayYmd, config.responseOverdueDays);
      var qaUndisposed = !qa.qaDisposition;

      kpi.total += 1;
      if (status === '待处理') kpi.pending += 1;
      else if (status === '待审核') kpi.pendingReview += 1;
      else if (status === '已关闭') kpi.closed += 1;
      if (overdue.responseOverdue) kpi.responseOverdue += 1;
      if (overdue.capaOverdue) kpi.capaOverdue += 1;
      if (qaUndisposed) kpi.qaUndisposed += 1;

      var auditLogs = [];
      if (cl.AuditLogJSON) {
        try {
          var parsedLogs = JSON.parse(cl.AuditLogJSON);
          if (Array.isArray(parsedLogs)) auditLogs = parsedLogs;
        } catch (e) {}
      }

      var hasTemplate = Boolean(cl.TemplateJSON);
      var templateSummary = null;
      if (cl.TemplateJSON) {
        try {
          var tpl = JSON.parse(cl.TemplateJSON);
          templateSummary = {
            what: tpl.what || '',
            when: tpl.when || '',
            where: tpl.where || '',
            trouble_desc: tpl.trouble_desc || '',
            pa: Array.isArray(tpl.pa) ? tpl.pa : [],
            rca_json: tpl.rca_json || ''
          };
        } catch (e) {}
      }

      return {
        alarmId: qa.alarmId,
        workshop: qa.workshop,
        shift: qa.shift,
        date: qa.date,
        alarmTime: qa.alarmTime,
        productName: qa.productName,
        sku: qa.sku,
        machineNo: qa.machineNo,
        standardVal: qa.standardVal,
        actualList: qa.actualList,
        diffList: qa.diffList,
        minActual: qa.minActual,
        maxActual: qa.maxActual,
        minDiff: qa.minDiff,
        cycle3Axis: qa.cycle3Axis,
        onSiteCause: qa.onSiteCause,
        onSiteAction: qa.onSiteAction,
        onSiteStatus: qa.onSiteStatus,
        follower: qa.follower,
        remark: qa.remark,
        freezeReason: qa.freezeReason,
        estQuarantineQty: qa.estQuarantineQty,
        stopTime: qa.stopTime,
        isStopped: qa.isStopped,
        actualQuarantineQty: qa.actualQuarantineQty,
        inspectQty: qa.inspectQty,
        inspectAppearance: qa.inspectAppearance,
        inspectPhysical: qa.inspectPhysical,
        inspector: qa.inspector,
        qaDisposition: qa.qaDisposition,
        qaUndisposed: qaUndisposed,
        rr: rr,
        rcaLink: rcaLink,
        rcaCategory: rcaCategory,
        status: status,
        simpleNote: cl.SimpleNote || '',
        actionSummary: cl.ActionSummary || '',
        owner: cl.Owner || '',
        ownerDisplay: cl.Owner || '',
        ownerName: stripCycleDisplayEmail_(cl.Owner || ''),
        planDueDate: planDueDate,
        capaDoneFlag: capaDoneFlag,
        hasTemplate: hasTemplate,
        templateSummary: templateSummary,
        pdfVersion: cl.PdfVersion || '',
        submittedBy: cl.SubmittedBy || '',
        submittedAt: cl.SubmittedAt || '',
        reviewedBy: cl.ReviewedBy || '',
        reviewedAt: cl.ReviewedAt || '',
        rejectReason: cl.RejectReason || '',
        auditLogs: auditLogs,
        updatedAt: cl.UpdatedAt || '',
        responseOverdue: overdue.responseOverdue,
        capaOverdue: overdue.capaOverdue,
        daysSinceAlarm: overdue.daysSinceAlarm
      };
    });

    // 默认按日期倒序、报警时间倒序
    records.sort(function (a, b) {
      var da = (a.date || '') + ' ' + (a.alarmTime || '');
      var db = (b.date || '') + ' ' + (b.alarmTime || '');
      return db.localeCompare(da);
    });

    return JSON.stringify({
      success: true,
      todayYmd: todayYmd,
      kpi: kpi,
      records: records,
      config: config,
      permissions: actor,
      assignableUsers: getCycleLowLimitAssignableUsers_(),
      webPage: getReleaseWebPage()
    });
  } catch (e) {
    return JSON.stringify({ success: false, message: e.message || String(e) });
  }
}

function getCycleLowLimitTemplateData(alarmId) {
  try {
    var id = String(alarmId || '').trim();
    if (!id) throw new Error('缺少报警编号 (alarmId)');
    var ss = SpreadsheetApp.openById(CYCLE_LOWLIMIT_SS_ID);
    var config = getCycleLowLimitConfig_(ss);
    var qaRows = readCycleLowLimitQARows_(ss);
    var qaRow = qaRows.find(function (r) { return r.alarmId === id; });
    if (!qaRow) throw new Error('未找到报警记录: ' + id);

    var clInfo = readCycleLowLimitCloseloopMap_(ss);
    var clRow = clInfo.map[id] || null;
    var prefill = buildCycleLowLimitPreFill_(qaRow, clRow);

    // 若之前保存了独立照片文件，按需读取为 data URI 供编辑页预览（不入表）
    if (prefill.formData && prefill.formData._photoFileId && !prefill.formData.photo) {
      try {
        var file = DriveApp.getFileById(prefill.formData._photoFileId);
        var blob = file.getBlob();
        prefill.formData.photo = 'data:' + blob.getContentType() + ';base64,' + Utilities.base64Encode(blob.getBytes());
      } catch (e) {
        // 图片不存在则跳过
      }
    }

    return JSON.stringify({
      success: true,
      mode: prefill.mode,
      formData: prefill.formData,
      rr: prefill.rr,
      rcaCategory: prefill.rcaCategory,
      rejectReason: prefill.rejectReason,
      alarmMeta: prefill.alarmMeta,
      rcaCategories: config.rcaCategories
    });
  } catch (e) {
    return JSON.stringify({ success: false, message: e.message || String(e) });
  }
}

function submitCycleLowLimitSimple(payloadStr) {
  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    var payload = JSON.parse(payloadStr || '{}');
    var validation = validateCycleLowLimitSubmission_('Simple', payload);
    if (!validation.valid) {
      return JSON.stringify({ success: false, message: validation.errors.join('；') });
    }

    var ss = SpreadsheetApp.openById(CYCLE_LOWLIMIT_SS_ID);
    var config = getCycleLowLimitConfig_(ss);
    var actor = resolveCycleLowLimitActor_(payload.userName, payload.userEmail, config);
    if (!actor.canSubmit) {
      return JSON.stringify({ success: false, message: '未识别当前提交人身份，无法提交' });
    }

    var alarmId = String(payload.alarmId || '').trim();
    var qaRows = readCycleLowLimitQARows_(ss);
    var qaRow = qaRows.find(function (r) { return r.alarmId === alarmId; });
    if (!qaRow) throw new Error('未找到报警记录: ' + alarmId);

    var ws = ensureCycleLowLimitCloseloopSheet_(ss);
    var clInfo = readCycleLowLimitCloseloopMap_(ss);
    var existing = clInfo.map[alarmId] || {};
    var prevStatus = existing.Status || '待处理';
    if (prevStatus === '已关闭') {
      return JSON.stringify({ success: false, message: '该报警已关闭，不可重复提交' });
    }

    var tz = Session.getScriptTimeZone() || 'Asia/Shanghai';
    var nowTs = Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd HH:mm:ss');
    var actorLabel = actor.email ? (actor.name ? actor.name + '【' + actor.email + '】' : actor.email) : actor.name;

    var updatedRow = {
      AlarmID: alarmId,
      RR: String(payload.rr || '').trim(),
      RCALink: String(payload.rcaLink || existing.RCALink || '').trim(),
      RCACategory: String(payload.rcaCategory || '').trim(),
      Status: '待审核',
      SimpleNote: String(payload.simpleNote || '').trim(),
      ActionSummary: '',
      Owner: existing.Owner || actorLabel,
      PlanDueDate: '',
      CapaDoneFlag: '是',
      TemplateJSON: '',
      PdfFileId: existing.PdfFileId || '',
      PdfVersion: existing.PdfVersion || '',
      SubmittedBy: actorLabel,
      SubmittedAt: nowTs,
      ReviewedBy: '',
      ReviewedAt: '',
      RejectReason: '',
      AuditLogJSON: appendCycleLowLimitAuditLog_(existing.AuditLogJSON, {
        ts: nowTs,
        actor: actorLabel,
        action: '提交审核（非Equipment简化流程）',
        statusFrom: prevStatus,
        statusTo: '待审核',
        note: 'R&R=' + payload.rr + '；RCA=' + payload.rcaCategory + '；说明=' + payload.simpleNote
      }),
      UpdatedAt: nowTs
    };

    upsertCycleLowLimitRow_(ws, clInfo.hMap, existing, updatedRow);

    var deepLink = getReleaseWebPage() + '?v=CycleLowLimitCloseloop&alarmId=' + encodeURIComponent(alarmId);
    var emailHtml =
      '<div style="font-family:Arial,sans-serif;font-size:14px;color:#222;">' +
      '<p>您好，注塑周期低下限闭环记录已提交待审核：</p>' +
      '<ul>' +
      '<li><b>报警编号</b>：' + alarmId + '</li>' +
      '<li><b>车间/机台</b>：' + qaRow.workshop + ' / ' + qaRow.machineNo + '（' + qaRow.date + ' ' + qaRow.shift + '班）</li>' +
      '<li><b>R&R</b>：' + updatedRow.RR + '</li>' +
      '<li><b>RCA 分类</b>：' + updatedRow.RCACategory + '</li>' +
      '<li><b>处理说明</b>：' + updatedRow.SimpleNote + '</li>' +
      '<li><b>提交人</b>：' + actorLabel + '</li>' +
      '</ul>' +
      '<p><a href="' + deepLink + '" style="display:inline-block;padding:8px 16px;background:#E60012;color:#fff;text-decoration:none;border-radius:4px;">点击进入 EDS 审核</a></p>' +
      '</div>';
    sendCycleLowLimitEmail_(config.reviewerEmails, '【周期低下限闭环-待审核】' + alarmId + ' ' + qaRow.machineNo, emailHtml);

    return JSON.stringify({ success: true, alarmId: alarmId, status: '待审核' });
  } catch (e) {
    return JSON.stringify({ success: false, message: e.message || String(e) });
  } finally {
    lock.releaseLock();
  }
}

function submitCycleLowLimitRCA(dataStr) {
  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    var data = JSON.parse(dataStr || '{}');
    var alarmId = String(data.alarmId || data.case_code || '').trim();
    data.alarmId = alarmId;
    data.case_code = alarmId;
    data.rr = 'Equipment';

    var validation = validateCycleLowLimitSubmission_('Equipment', data);
    if (!validation.valid) {
      return JSON.stringify({ success: false, message: validation.errors.join('；') });
    }

    var ss = SpreadsheetApp.openById(CYCLE_LOWLIMIT_SS_ID);
    var config = getCycleLowLimitConfig_(ss);
    var actor = resolveCycleLowLimitActor_(data._submittedByName, data._submittedByEmail, config);
    var qaRows = readCycleLowLimitQARows_(ss);
    var qaRow = qaRows.find(function (r) { return r.alarmId === alarmId; });
    if (!qaRow) throw new Error('未找到报警记录: ' + alarmId);

    var ws = ensureCycleLowLimitCloseloopSheet_(ss);
    var clInfo = readCycleLowLimitCloseloopMap_(ss);
    var existing = clInfo.map[alarmId] || {};
    var prevStatus = existing.Status || '待处理';
    if (prevStatus === '已关闭') {
      return JSON.stringify({ success: false, message: '该报警已关闭，不可重复提交' });
    }

    // 剥离 base64 图片到 Drive 独立文件，严禁将 base64 存入单元格
    var folderId = config.pdfFolderId || CYCLE_LOWLIMIT_DEFAULT_PDF_FOLDER_ID;
    var folder = DriveApp.getFolderById(folderId);

    var oldPhotoId = '';
    if (existing.TemplateJSON) {
      try {
        var oldTpl = JSON.parse(existing.TemplateJSON);
        oldPhotoId = String((oldTpl && oldTpl._photoFileId) || '');
      } catch (e) {}
    }

    var dataForSheet = Object.assign({}, data);
    delete dataForSheet._source;
    delete dataForSheet._editMode;
    delete dataForSheet._submittedByName;
    delete dataForSheet._submittedByEmail;
    delete dataForSheet.fault_category;
    delete dataForSheet.fault_category_text;
    delete dataForSheet.rca;
    delete dataForSheet.photo; // 绝不把 base64 写入单元格

    if (data.photo) {
      try {
        var photoBase64 = data.photo.indexOf(',') !== -1 ? data.photo.split(',')[1] : data.photo;
        var photoBlob = Utilities.newBlob(Utilities.base64Decode(photoBase64), 'image/jpeg', '[周期低下限]_' + alarmId + '_photo.jpg');
        var photoFile = folder.createFile(photoBlob);
        dataForSheet._photoFileId = photoFile.getId();
        if (oldPhotoId) {
          try { DriveApp.getFileById(oldPhotoId).setTrashed(true); } catch (e) {}
        }
      } catch (e) {
        console.warn('保存图片到 Drive 失败:', e);
      }
    } else if (oldPhotoId) {
      dataForSheet._photoFileId = '';
      try { DriveApp.getFileById(oldPhotoId).setTrashed(true); } catch (e) {}
    }

    // 计算 PDF 版本并生成 PDF（复用 Code.js 的 generateFailureReportPDF_，不写 Failure_Database）
    var prevVer = Number(existing.PdfVersion || 0);
    var newVer = prevVer > 0 ? prevVer + 1 : 1;
    var verSuffix = newVer > 1 ? '_v' + newVer : '';
    var fileName = '[周期低下限]_' + alarmId + '_' + (qaRow.workshop || 'INJ') + '_' + (qaRow.machineNo || data.aem_no || '') + verSuffix + '.pdf';

    var pdfPayload = Object.assign({}, data, {
      _reportTagCn: '【周期低下限】',
      _reportTagEn: '[Cycle Low-Limit]'
    });
    var pdfBlob = generateFailureReportPDF_(pdfPayload);
    pdfBlob.setName(fileName);
    var pdfFile = folder.createFile(pdfBlob);
    var fileUrl = pdfFile.getUrl();
    var fileId = pdfFile.getId();

    // 清理旧版本 PDF
    if (existing.PdfFileId) {
      try { DriveApp.getFileById(existing.PdfFileId).setTrashed(true); } catch (e) {}
    }

    var capaInfo = extractCycleLowLimitCapaSummary_(data);
    var tz = Session.getScriptTimeZone() || 'Asia/Shanghai';
    var nowTs = Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd HH:mm:ss');
    var actorLabel = actor.email ? (actor.name ? actor.name + '【' + actor.email + '】' : actor.email) : (actor.name || stripCycleDisplayEmail_(data.analyst || ''));

    var updatedRow = {
      AlarmID: alarmId,
      RR: 'Equipment',
      RCALink: fileUrl,
      RCACategory: String(data.rcaCategory || '').trim(),
      Status: '待审核',
      SimpleNote: '',
      ActionSummary: capaInfo.actionSummary,
      Owner: existing.Owner || capaInfo.owner || actorLabel,
      PlanDueDate: capaInfo.planDueDate,
      CapaDoneFlag: '否',
      TemplateJSON: JSON.stringify(dataForSheet),
      PdfFileId: fileId,
      PdfVersion: String(newVer),
      SubmittedBy: actorLabel,
      SubmittedAt: nowTs,
      ReviewedBy: '',
      ReviewedAt: '',
      RejectReason: '',
      AuditLogJSON: appendCycleLowLimitAuditLog_(existing.AuditLogJSON, {
        ts: nowTs,
        actor: actorLabel,
        action: newVer > 1 ? '修改重提 5-Why/CAPA（PDF v' + newVer + '）' : '提交 5-Why/CAPA（PDF v1）',
        statusFrom: prevStatus,
        statusTo: '待审核',
        note: 'RCA=' + data.rcaCategory + '；CAPA=' + capaInfo.capaCount + '条；最晚计划=' + (capaInfo.planDueDate || '-')
      }),
      UpdatedAt: nowTs
    };

    upsertCycleLowLimitRow_(ws, clInfo.hMap, existing, updatedRow);

    var deepLink = getReleaseWebPage() + '?v=CycleLowLimitCloseloop&alarmId=' + encodeURIComponent(alarmId);
    var emailHtml =
      '<div style="font-family:Arial,sans-serif;font-size:14px;color:#222;">' +
      '<p>您好，注塑周期低下限 <b>Equipment RCA 报告</b> 已提交待审核：</p>' +
      '<ul>' +
      '<li><b>报警编号</b>：' + alarmId + '</li>' +
      '<li><b>车间/机台</b>：' + qaRow.workshop + ' / ' + qaRow.machineNo + '（' + qaRow.date + ' ' + qaRow.shift + '班）</li>' +
      '<li><b>RCA 分类</b>：' + updatedRow.RCACategory + '</li>' +
      '<li><b>CAPA 摘要</b>：' + updatedRow.ActionSummary + '</li>' +
      '<li><b>计划完成日期</b>：' + (updatedRow.PlanDueDate || '-') + '</li>' +
      '<li><b>RCA PDF</b>：<a href="' + fileUrl + '">' + fileName + '</a></li>' +
      '<li><b>提交人</b>：' + actorLabel + '</li>' +
      '</ul>' +
      '<p><a href="' + deepLink + '" style="display:inline-block;padding:8px 16px;background:#E60012;color:#fff;text-decoration:none;border-radius:4px;">点击进入 EDS 审核</a></p>' +
      '</div>';
    sendCycleLowLimitEmail_(config.reviewerEmails, '【周期低下限RCA-待审核】' + alarmId + ' ' + qaRow.machineNo, emailHtml);

    return JSON.stringify({
      success: true,
      alarmId: alarmId,
      fileUrl: fileUrl,
      fileName: fileName,
      status: '待审核',
      webPage: getReleaseWebPage()
    });
  } catch (e) {
    return JSON.stringify({ success: false, message: e.message || String(e) });
  } finally {
    lock.releaseLock();
  }
}

function reviewCycleLowLimit(alarmId, decision, comment, userName, userEmail) {
  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    var id = String(alarmId || '').trim();
    var act = String(decision || '').trim();
    var note = String(comment || '').trim();
    if (!id) return JSON.stringify({ success: false, message: '缺少报警编号' });
    if (act !== 'approve' && act !== 'reject') {
      return JSON.stringify({ success: false, message: '无效审核动作: ' + act });
    }
    if (act === 'reject' && !note) {
      return JSON.stringify({ success: false, message: '驳回时必须填写驳回原因' });
    }

    var ss = SpreadsheetApp.openById(CYCLE_LOWLIMIT_SS_ID);
    var config = getCycleLowLimitConfig_(ss);
    var actor = resolveCycleLowLimitActor_(userName, userEmail, config);
    if (!actor.isReviewer) {
      return JSON.stringify({ success: false, message: '无审核权限：仅审核人名单或管理员可执行审核操作' });
    }

    var ws = ensureCycleLowLimitCloseloopSheet_(ss);
    var clInfo = readCycleLowLimitCloseloopMap_(ss);
    var existing = clInfo.map[id];
    if (!existing) return JSON.stringify({ success: false, message: '未找到闭环记录: ' + id });
    if (existing.Status !== '待审核') {
      return JSON.stringify({ success: false, message: '当前状态为【' + existing.Status + '】，仅【待审核】记录可执行审核' });
    }

    var tz = Session.getScriptTimeZone() || 'Asia/Shanghai';
    var nowTs = Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd HH:mm:ss');
    var reviewerLabel = actor.email ? (actor.name ? actor.name + '【' + actor.email + '】' : actor.email) : actor.name;
    var nextStatus = (act === 'approve') ? '已关闭' : '待处理';

    var updatedRow = Object.assign({}, existing);
    updatedRow.Status = nextStatus;
    updatedRow.ReviewedBy = reviewerLabel;
    updatedRow.ReviewedAt = nowTs;
    updatedRow.RejectReason = (act === 'reject') ? note : '';
    updatedRow.AuditLogJSON = appendCycleLowLimitAuditLog_(existing.AuditLogJSON, {
      ts: nowTs,
      actor: reviewerLabel,
      action: act === 'approve' ? '审核通过' : '审核驳回',
      statusFrom: '待审核',
      statusTo: nextStatus,
      note: note || (act === 'approve' ? '审核通过，报警闭环关闭' : '')
    });
    updatedRow.UpdatedAt = nowTs;

    upsertCycleLowLimitRow_(ws, clInfo.hMap, existing, updatedRow);

    if (act === 'reject') {
      var submitterEmail = findCycleLowLimitEmailByName_(existing.SubmittedBy);
      if (submitterEmail) {
        var deepLink = getReleaseWebPage() + '?v=CycleLowLimitCloseloop&alarmId=' + encodeURIComponent(id);
        var emailHtml =
          '<div style="font-family:Arial,sans-serif;font-size:14px;color:#222;">' +
          '<p>您好，您提交的注塑周期低下限闭环记录已被驳回，请修改后重新提交：</p>' +
          '<ul>' +
          '<li><b>报警编号</b>：' + id + '</li>' +
          '<li><b>R&R / RCA</b>：' + (existing.RR || '-') + ' / ' + (existing.RCACategory || '-') + '</li>' +
          '<li><b>驳回原因</b>：<span style="color:#E60012;font-weight:bold;">' + note + '</span></li>' +
          '<li><b>审核人</b>：' + reviewerLabel + '</li>' +
          '</ul>' +
          '<p><a href="' + deepLink + '" style="display:inline-block;padding:8px 16px;background:#E60012;color:#fff;text-decoration:none;border-radius:4px;">点击返回修改重提</a></p>' +
          '</div>';
        sendCycleLowLimitEmail_([submitterEmail], '【周期低下限闭环-驳回】' + id, emailHtml);
      }
    }

    return JSON.stringify({ success: true, alarmId: id, status: nextStatus });
  } catch (e) {
    return JSON.stringify({ success: false, message: e.message || String(e) });
  } finally {
    lock.releaseLock();
  }
}

function updateCycleLowLimitCapaStatus(alarmId, capaDone, userName, userEmail) {
  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    var id = String(alarmId || '').trim();
    var flag = (capaDone === true || capaDone === '是') ? '是' : '否';
    if (!id) return JSON.stringify({ success: false, message: '缺少报警编号' });

    var ss = SpreadsheetApp.openById(CYCLE_LOWLIMIT_SS_ID);
    var config = getCycleLowLimitConfig_(ss);
    var actor = resolveCycleLowLimitActor_(userName, userEmail, config);
    var ws = ensureCycleLowLimitCloseloopSheet_(ss);
    var clInfo = readCycleLowLimitCloseloopMap_(ss);
    var existing = clInfo.map[id];
    if (!existing) return JSON.stringify({ success: false, message: '未找到闭环记录: ' + id });

    var tz = Session.getScriptTimeZone() || 'Asia/Shanghai';
    var nowTs = Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd HH:mm:ss');
    var actorLabel = actor.email ? (actor.name ? actor.name + '【' + actor.email + '】' : actor.email) : actor.name;

    var updatedRow = Object.assign({}, existing);
    updatedRow.CapaDoneFlag = flag;
    updatedRow.AuditLogJSON = appendCycleLowLimitAuditLog_(existing.AuditLogJSON, {
      ts: nowTs,
      actor: actorLabel,
      action: '更新 CAPA 完成状态',
      statusFrom: existing.Status,
      statusTo: existing.Status,
      note: 'CAPA 完成标志改为：' + flag
    });
    updatedRow.UpdatedAt = nowTs;

    upsertCycleLowLimitRow_(ws, clInfo.hMap, existing, updatedRow);
    return JSON.stringify({ success: true, alarmId: id, capaDoneFlag: flag });
  } catch (e) {
    return JSON.stringify({ success: false, message: e.message || String(e) });
  } finally {
    lock.releaseLock();
  }
}

function assignCycleLowLimitOwner(alarmId, ownerDisplay, assignNote, userName, userEmail) {
  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    var id = String(alarmId || '').trim();
    var targetOwner = String(ownerDisplay || '').trim();
    var note = String(assignNote || '').trim();

    var ss = SpreadsheetApp.openById(CYCLE_LOWLIMIT_SS_ID);
    var config = getCycleLowLimitConfig_(ss);
    var actor = resolveCycleLowLimitActor_(userName, userEmail, config);
    if (!actor.canSubmit) {
      return JSON.stringify({ success: false, message: '未识别当前操作人身份，无法分配责任人' });
    }

    var qaRows = readCycleLowLimitQARows_(ss);
    var qaRow = qaRows.find(function (r) { return r.alarmId === id; });
    if (!qaRow) return JSON.stringify({ success: false, message: '未找到报警记录: ' + id });

    var ws = ensureCycleLowLimitCloseloopSheet_(ss);
    var clInfo = readCycleLowLimitCloseloopMap_(ss);
    var existing = clInfo.map[id] || {};
    var curStatus = existing.Status || '待处理';

    var validation = validateCycleLowLimitAssignment_(id, targetOwner, curStatus);
    if (!validation.valid) {
      return JSON.stringify({ success: false, message: validation.errors.join('；') });
    }

    var tz = Session.getScriptTimeZone() || 'Asia/Shanghai';
    var nowTs = Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd HH:mm:ss');
    var actorLabel = actor.email ? (actor.name ? actor.name + '【' + actor.email + '】' : actor.email) : actor.name;
    var prevOwner = String(existing.Owner || '').trim();
    var actionLabel = prevOwner ? '改派责任人' : '分配责任人';

    var updatedRow = {
      AlarmID: id,
      RR: existing.RR || '',
      RCALink: existing.RCALink || '',
      RCACategory: existing.RCACategory || '',
      Status: curStatus,
      SimpleNote: existing.SimpleNote || '',
      ActionSummary: existing.ActionSummary || '',
      Owner: targetOwner,
      PlanDueDate: existing.PlanDueDate || '',
      CapaDoneFlag: existing.CapaDoneFlag || '否',
      TemplateJSON: existing.TemplateJSON || '',
      PdfFileId: existing.PdfFileId || '',
      PdfVersion: existing.PdfVersion || '',
      SubmittedBy: existing.SubmittedBy || '',
      SubmittedAt: existing.SubmittedAt || '',
      ReviewedBy: existing.ReviewedBy || '',
      ReviewedAt: existing.ReviewedAt || '',
      RejectReason: existing.RejectReason || '',
      AuditLogJSON: appendCycleLowLimitAuditLog_(existing.AuditLogJSON, {
        ts: nowTs,
        actor: actorLabel,
        action: actionLabel,
        statusFrom: curStatus,
        statusTo: curStatus,
        note: (prevOwner ? '由 ' + prevOwner + ' 改派给 ' : '指派给 ') + targetOwner + (note ? '；说明：' + note : '')
      }),
      UpdatedAt: nowTs
    };

    upsertCycleLowLimitRow_(ws, clInfo.hMap, existing, updatedRow);

    var emailed = false;
    var assigneeEmail = findCycleLowLimitEmailByName_(targetOwner);
    if (assigneeEmail) {
      var minActualText = qaRow.minActual !== null ? qaRow.minActual + 's' : '-';
      var deepLink = getReleaseWebPage() + '?v=CycleLowLimitCloseloop&alarmId=' + encodeURIComponent(id);
      var emailHtml =
        '<div style="font-family:Arial,sans-serif;font-size:14px;color:#222;">' +
        '<p>您好，有一条注塑周期低下限报警已指派由您跟进闭环：</p>' +
        '<ul>' +
        '<li><b>报警编号</b>：' + id + '</li>' +
        '<li><b>车间 / 机台</b>：' + qaRow.workshop + ' / ' + qaRow.machineNo + '（' + qaRow.date + ' ' + qaRow.shift + '班）</li>' +
        '<li><b>SKU / 产品</b>：' + ([qaRow.sku, qaRow.productName].filter(Boolean).join(' / ') || '-') + '</li>' +
        '<li><b>标准周期 vs 最低实测</b>：' + (qaRow.standardVal || '-') + 's / ' + minActualText + '</li>' +
        '<li><b>指派人</b>：' + actorLabel + '</li>' +
        (note ? '<li><b>指派说明</b>：' + note + '</li>' : '') +
        '</ul>' +
        '<p><a href="' + deepLink + '" style="display:inline-block;padding:8px 16px;background:#E60012;color:#fff;text-decoration:none;border-radius:4px;">点击进入 EDS 处理闭环</a></p>' +
        '</div>';
      emailed = sendCycleLowLimitEmail_([assigneeEmail], '【周期低下限闭环-待处理指派】' + id + ' ' + qaRow.machineNo, emailHtml);
    }

    return JSON.stringify({
      success: true,
      alarmId: id,
      owner: targetOwner,
      ownerName: stripCycleDisplayEmail_(targetOwner),
      emailed: emailed
    });
  } catch (e) {
    return JSON.stringify({ success: false, message: e.message || String(e) });
  } finally {
    lock.releaseLock();
  }
}
