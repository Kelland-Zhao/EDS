// ============================================================
//  UPDT Top5 交班补录后端 / UPDT Top5 Shift Backfill Backend
// ============================================================

var UPDT_TOP5_SS_ID = '1bB4uQ8-BPNkhgJIqhcoqs7ExwZoDmZ7Fv5UV9a6KAdo';
var UPDT_TOP5_SHEET_NAME = 'Sheet1';
var UPDT_TOP5_SHIFT_SS_ID = '10Fnrqc1AUiPqOi-b2UsKgR-Ww-BNdIla_HB_HjVdI0w';
var UPDT_TOP5_SHIFT_SHEET_NAME = 'Shift_Records';

var UPDT_TOP5_ALLOWED_USERS = [
  {
    displayName: '卢少辉',
    defaultWorkshop: 'TB2',
    emails: ['andy_lu@colpal.com'],
    names: ['卢少辉', 'andy lu', 'andy_lu']
  },
  {
    displayName: '季勇',
    defaultWorkshop: 'TB1',
    emails: ['yong_ji@colpal.com'],
    names: ['季勇', 'yong ji', 'yong_ji']
  },
  {
    displayName: 'Kelland',
    defaultWorkshop: 'ALL',
    emails: ['kelland_zhao@colpal.com'],
    names: ['赵阳', 'kelland', 'kelland zhao', 'kelland_zhao']
  }
];

var UPDT_VALID_SHIFTS = ['A班', 'B班', 'C班'];
var UPDT_VALID_CATEGORIES = ['设备维修', '模具维修', '自动化维修', '工艺调整'];
var UPDT_VALID_STATUSES = ['已解决/ Solved', '未解决/ Unsolved'];

// ==================== 纯辅助函数（支持 Node vm 单测） ====================

/**
 * 解析 EDS 登录人或 Google Session 邮箱权限（优先 EDS 登录人姓名）。
 */
function resolveUpdtTop5UserAccess_(edsName, sessionEmail) {
  var nameNorm = String(edsName || '').trim().toLowerCase();
  var emailNorm = String(sessionEmail || '').trim().toLowerCase();

  function matchByName(norm) {
    if (!norm) return null;
    for (var i = 0; i < UPDT_TOP5_ALLOWED_USERS.length; i++) {
      var u = UPDT_TOP5_ALLOWED_USERS[i];
      if (u.names.indexOf(norm) !== -1) {
        return {
          allowed: true,
          displayName: u.displayName,
          defaultWorkshop: u.defaultWorkshop
        };
      }
    }
    return null;
  }

  function matchByEmail(norm) {
    if (!norm) return null;
    for (var i = 0; i < UPDT_TOP5_ALLOWED_USERS.length; i++) {
      var u = UPDT_TOP5_ALLOWED_USERS[i];
      if (u.emails.indexOf(norm) !== -1) {
        return {
          allowed: true,
          displayName: u.displayName,
          defaultWorkshop: u.defaultWorkshop
        };
      }
    }
    return null;
  }

  if (nameNorm) {
    var byName = matchByName(nameNorm);
    if (byName) return byName;
    // 若明确传了非空但未授权的 EDS 用户名，仅当与邮箱均不匹配时拒绝（防止共享账号绕过）
    return { allowed: false, displayName: String(edsName || '').trim(), defaultWorkshop: '' };
  }

  var byEmail = matchByEmail(emailNorm);
  if (byEmail) return byEmail;

  return { allowed: false, displayName: '', defaultWorkshop: '' };
}

/**
 * 将日期值标准化为 yyyy-MM-dd（支持 Date、yyyy-MM-dd、yyyy/MM/dd 及表格序列值字符串）。
 */
function normalizeUpdtDateYmd_(val) {
  if (val instanceof Date && !isNaN(val.getTime())) {
    if (typeof Utilities !== 'undefined' && Utilities.formatDate) {
      return Utilities.formatDate(val, 'Asia/Shanghai', 'yyyy-MM-dd');
    }
    var y = val.getFullYear();
    var m = String(val.getMonth() + 1).padStart(2, '0');
    var d = String(val.getDate()).padStart(2, '0');
    return y + '-' + m + '-' + d;
  }
  var s = String(val == null ? '' : val).trim();
  if (!s) return '';
  var mYmd = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (mYmd) {
    return mYmd[1] + '-' + String(Number(mYmd[2])).padStart(2, '0') + '-' + String(Number(mYmd[3])).padStart(2, '0');
  }
  return '';
}

/**
 * 将 yyyy-MM-dd 转为 Shift_Records 的 yyyy/MM/dd 格式。
 */
function toShiftSlashDate_(ymd) {
  var norm = normalizeUpdtDateYmd_(ymd);
  return norm ? norm.replace(/-/g, '/') : '';
}

/**
 * 从 F 列文本提取系统 MDT 小时数，例如 "MDT: 7.42h, SPL: ..." -> 7.42。
 */
function parseSystemMdtHours_(mdtText) {
  var m = String(mdtText || '').match(/MDT\s*[:：]\s*([\d.]+)\s*h/i);
  if (!m) return null;
  var n = Number(m[1]);
  return isNaN(n) || !isFinite(n) ? null : n;
}

/**
 * 从交班记录文本累计所有 "(维修XX分钟)" 的分钟数。
 */
function sumShiftMinutesFromHandover_(handoverText) {
  var text = String(handoverText || '');
  var re = /维修\s*([\d.]+)\s*分钟/g;
  var total = 0;
  var match;
  while ((match = re.exec(text)) !== null) {
    var n = Number(match[1]);
    if (!isNaN(n) && isFinite(n) && n > 0) {
      total += n;
    }
  }
  return total;
}

/**
 * 重算 Sheet1 J 列 "⏱️ MDT 对账结论"（阈值 ±0.50h，严格对齐原表逻辑）。
 */
function recomputeMdtReconciliation_(sysMdtHours, totalShiftMinutes) {
  var sys = Number(sysMdtHours);
  var shiftHours = Number(totalShiftMinutes || 0) / 60;
  var diff = sys - shiftHours;
  var conclusion = 'MDT与维修时间相符';
  if (diff > 0.500001) {
    conclusion = '漏报异常：系统时长远大于交班维修！';
  } else if (diff < -0.500001) {
    conclusion = '多报异常：交班合计报修远大于系统记录！';
  }
  return '【核对】：系统 ' + sys.toFixed(2) + ' 小时 vs 交班合计 ' + shiftHours.toFixed(2) + ' 小时。\n【结论】：' + conclusion;
}

/**
 * 生成追加到 Sheet1 H 列的单条补录文本。
 */
function formatHandoverAppendLine_(payload) {
  var shift = String(payload.shift || '').trim();
  var problemDesc = String(payload.problemDesc || '').trim();
  var category = String(payload.category || '').trim();
  var processDesc = String(payload.processDesc || '').trim();
  var minutes = Number(payload.minutes);
  return '[' + shift + '][早班补录] ' + problemDesc + ' | 【' + category + '】：' + processDesc + ' (维修' + minutes + '分钟)';
}

/**
 * 将新行合并进 Sheet1 H 列原文本：原值为空或 "无" 时直接替换，否则换行追加。
 */
function mergeHandoverCellText_(existingText, newLine) {
  var cur = String(existingText == null ? '' : existingText).trim();
  if (!cur || cur === '无') {
    return newLine;
  }
  return cur + '\n' + newLine;
}

/**
 * 生成 Shift_Records E 列四段式处理过程文本。
 */
function formatShiftProcessBlock_(category, processDesc) {
  var desc = String(processDesc || '').trim();
  return UPDT_VALID_CATEGORIES.map(function (cat) {
    return '【' + cat + '】：' + (cat === category ? desc : '');
  }).join('\n');
}

/**
 * 校验补录提交参数；状态严格必填（无默认值）。
 */
function validateUpdtBackfillPayload_(payload) {
  var p = payload || {};
  var date = normalizeUpdtDateYmd_(p.date);
  var workshop = String(p.workshop || '').trim().toUpperCase();
  var machineNo = String(p.machineNo || '').trim();
  var shift = String(p.shift || '').trim();
  var category = String(p.category || '').trim();
  var status = String(p.status || '').trim();
  var problemDesc = String(p.problemDesc || '').trim();
  var processDesc = String(p.processDesc || '').trim();
  var minutes = Number(p.minutes);

  if (!date) return { ok: false, error: '缺少有效生产日期' };
  if (workshop !== 'TB1' && workshop !== 'TB2') return { ok: false, error: '车间必须为 TB1 或 TB2' };
  if (!machineNo) return { ok: false, error: '缺少标准机台号' };
  if (UPDT_VALID_SHIFTS.indexOf(shift) === -1) return { ok: false, error: '请选择有效的漏报班次（A班/B班/C班）' };
  if (UPDT_VALID_CATEGORIES.indexOf(category) === -1) return { ok: false, error: '请选择有效的维修分类' };
  if (UPDT_VALID_STATUSES.indexOf(status) === -1) return { ok: false, error: '请明确选择当前处理状态（已解决或未解决）' };
  if (!problemDesc) return { ok: false, error: '请填写问题描述' };
  if (!processDesc) return { ok: false, error: '请填写处理过程' };
  if (isNaN(minutes) || !isFinite(minutes) || minutes <= 0 || minutes > 1440) {
    return { ok: false, error: '维修时间（分钟）必须为大于 0 且不超过 1440 的数字' };
  }

  return {
    ok: true,
    clean: {
      rowNumber: p.rowNumber ? Number(p.rowNumber) : 0,
      date: date,
      workshop: workshop,
      machineType: String(p.machineType || '').trim(),
      machineNo: machineNo,
      shift: shift,
      category: category,
      status: status,
      problemDesc: problemDesc,
      processDesc: processDesc,
      minutes: Math.round(minutes * 100) / 100,
      repairer: String(p.repairer || '').trim(),
      directCause: String(p.directCause || '').trim(),
      suggestion: String(p.suggestion || '').trim()
    }
  };
}

/**
 * 构造写入 Database_Shift -> Shift_Records 的 24 列数据（与 Code.js submitFailure A:X 列完全对齐）。
 */
function buildShiftRecordRow_(payload, operatorName, recordId) {
  var minutes = Number(payload.minutes);
  var needFailureReport = minutes < 240 ? '否' : '';
  return [
    String(recordId || ''),
    payload.shift,
    payload.machineNo,
    payload.problemDesc,
    formatShiftProcessBlock_(payload.category, payload.processDesc),
    payload.status,
    payload.repairer || '',
    String(minutes),
    '',
    '',
    '',
    toShiftSlashDate_(payload.date),
    '',
    String(operatorName || ''),
    payload.workshop,
    'INJ',
    '',
    payload.machineType || '',
    '',
    needFailureReport,
    '否',
    '',
    payload.directCause || '',
    payload.suggestion || ''
  ];
}

function buildUpdtHeaderMap_(headers) {
  var map = Object.create(null);
  (headers || []).forEach(function (h, idx) {
    var key = String(h == null ? '' : h).replace(/\s+/g, ' ').trim();
    if (key && map[key] === undefined) map[key] = idx;
  });
  return map;
}

function findUpdtColIndex_(headerMap, candidates) {
  for (var i = 0; i < candidates.length; i++) {
    if (headerMap[candidates[i]] !== undefined) return headerMap[candidates[i]];
  }
  return -1;
}

function getUpdtCellStr_(row, idx) {
  if (idx < 0 || idx >= row.length) return '';
  return String(row[idx] == null ? '' : row[idx]).trim();
}

// ==================== GAS 服务端接口 ====================

function getActiveUpdtSessionEmail_() {
  try {
    return String(Session.getActiveUser().getEmail() || '').trim();
  } catch (e) {
    return '';
  }
}

function generateUpdtShiftRecordId_() {
  return Utilities.formatDate(new Date(), 'Asia/Shanghai', 'yyyyMMddHHmmss') + '-B';
}

function checkUpdtTop5BackfillPermission(edsName) {
  var access = resolveUpdtTop5UserAccess_(edsName, getActiveUpdtSessionEmail_());
  return JSON.stringify(access);
}

function readUpdtSheetRowObjects_(ws) {
  var lastRow = ws.getLastRow();
  var lastCol = ws.getLastColumn();
  if (lastRow < 1 || lastCol < 1) return { headerMap: {}, cols: {}, rows: [] };

  var displayValues = ws.getRange(1, 1, lastRow, lastCol).getDisplayValues();
  var rawValues = ws.getRange(1, 1, lastRow, lastCol).getValues();
  var headerMap = buildUpdtHeaderMap_(displayValues[0]);

  var cols = {
    date: findUpdtColIndex_(headerMap, ['日期']),
    workshop: findUpdtColIndex_(headerMap, ['车间']),
    machineType: findUpdtColIndex_(headerMap, ['机型']),
    machineNo: findUpdtColIndex_(headerMap, ['标准机台号']),
    updt: findUpdtColIndex_(headerMap, ['UPDT']),
    mdtSummary: findUpdtColIndex_(headerMap, ['MDT / SPL / PM / CO']),
    cycleAlarm: findUpdtColIndex_(headerMap, ['周期报警记录']),
    handover: findUpdtColIndex_(headerMap, ['交班记录 (含维修时间)']),
    sdmFollowup: findUpdtColIndex_(headerMap, ['SDM 会议跟进']),
    reconciliation: findUpdtColIndex_(headerMap, ['⏱️ MDT 对账结论'])
  };

  var rows = [];
  for (var r = 1; r < displayValues.length; r++) {
    var dispRow = displayValues[r];
    var rawRow = rawValues[r];
    var dateYmd = normalizeUpdtDateYmd_(rawRow[cols.date]) || normalizeUpdtDateYmd_(dispRow[cols.date]);
    var machineNo = getUpdtCellStr_(dispRow, cols.machineNo);
    if (!dateYmd || !machineNo) continue;

    var handover = getUpdtCellStr_(dispRow, cols.handover);
    var reconciliation = getUpdtCellStr_(dispRow, cols.reconciliation);
    rows.push({
      rowNumber: r + 1,
      date: dateYmd,
      workshop: getUpdtCellStr_(dispRow, cols.workshop).toUpperCase(),
      machineType: getUpdtCellStr_(dispRow, cols.machineType),
      machineNo: machineNo,
      updt: getUpdtCellStr_(dispRow, cols.updt),
      mdtSummary: getUpdtCellStr_(dispRow, cols.mdtSummary),
      cycleAlarm: getUpdtCellStr_(dispRow, cols.cycleAlarm),
      handover: handover,
      sdmFollowup: getUpdtCellStr_(dispRow, cols.sdmFollowup),
      reconciliation: reconciliation,
      isLeak: reconciliation.indexOf('漏报') !== -1,
      hasBackfill: handover.indexOf('[早班补录]') !== -1
    });
  }

  return { headerMap: headerMap, cols: cols, rows: rows };
}

function getUpdtTop5BackfillData(edsName, targetDate) {
  try {
    var access = resolveUpdtTop5UserAccess_(edsName, getActiveUpdtSessionEmail_());
    if (!access.allowed) {
      return JSON.stringify({ ok: false, error: '当前账号无权访问 UPDT Top5 交班补录模块' });
    }

    var ss = SpreadsheetApp.openById(UPDT_TOP5_SS_ID);
    var ws = ss.getSheetByName(UPDT_TOP5_SHEET_NAME);
    if (!ws) {
      return JSON.stringify({ ok: false, error: '未找到工作表 ' + UPDT_TOP5_SHEET_NAME });
    }

    var parsed = readUpdtSheetRowObjects_(ws);
    var dateSet = Object.create(null);
    parsed.rows.forEach(function (item) {
      dateSet[item.date] = true;
    });
    var availableDates = Object.keys(dateSet).sort().reverse();
    var reqDate = normalizeUpdtDateYmd_(targetDate);
    var activeDate = (reqDate && dateSet[reqDate]) ? reqDate : (availableDates[0] || '');

    var filtered = parsed.rows.filter(function (item) {
      return item.date === activeDate;
    });

    return JSON.stringify({
      ok: true,
      user: access,
      targetDate: activeDate,
      availableDates: availableDates,
      rows: filtered
    });
  } catch (e) {
    return JSON.stringify({ ok: false, error: '读取数据失败：' + e.toString() });
  }
}

function submitUpdtTop5Backfill(edsName, payload) {
  var lock = LockService.getScriptLock();
  var locked = false;
  try {
    var access = resolveUpdtTop5UserAccess_(edsName, getActiveUpdtSessionEmail_());
    if (!access.allowed) {
      return JSON.stringify({ ok: false, error: '当前账号无权提交 UPDT Top5 交班补录' });
    }

    var check = validateUpdtBackfillPayload_(payload);
    if (!check.ok) {
      return JSON.stringify({ ok: false, error: check.error });
    }
    var clean = check.clean;

    locked = lock.tryLock(15000);
    if (!locked) {
      return JSON.stringify({ ok: false, error: '系统正忙，请稍后重试' });
    }

    var ss = SpreadsheetApp.openById(UPDT_TOP5_SS_ID);
    var ws = ss.getSheetByName(UPDT_TOP5_SHEET_NAME);
    if (!ws) {
      return JSON.stringify({ ok: false, error: '未找到工作表 ' + UPDT_TOP5_SHEET_NAME });
    }

    var parsed = readUpdtSheetRowObjects_(ws);
    var cols = parsed.cols;
    if (cols.handover < 0 || cols.reconciliation < 0 || cols.mdtSummary < 0) {
      return JSON.stringify({ ok: false, error: 'Sheet1 缺少交班记录或 MDT 对账表头列' });
    }

    var targetItem = null;
    if (clean.rowNumber > 1) {
      for (var i = 0; i < parsed.rows.length; i++) {
        if (parsed.rows[i].rowNumber === clean.rowNumber &&
            parsed.rows[i].date === clean.date &&
            parsed.rows[i].machineNo === clean.machineNo) {
          targetItem = parsed.rows[i];
          break;
        }
      }
    }
    if (!targetItem) {
      for (var j = 0; j < parsed.rows.length; j++) {
        if (parsed.rows[j].date === clean.date && parsed.rows[j].machineNo === clean.machineNo) {
          targetItem = parsed.rows[j];
          break;
        }
      }
    }
    if (!targetItem) {
      return JSON.stringify({ ok: false, error: '未在 Sheet1 中找到匹配的机台记录（' + clean.date + ' / ' + clean.machineNo + '）' });
    }

    if (!clean.machineType && targetItem.machineType) {
      clean.machineType = targetItem.machineType;
    }

    var appendLine = formatHandoverAppendLine_(clean);
    var mergedHandover = mergeHandoverCellText_(targetItem.handover, appendLine);
    var sysMdtHours = parseSystemMdtHours_(targetItem.mdtSummary);
    var totalShiftMin = sumShiftMinutesFromHandover_(mergedHandover);
    var newReconciliation = sysMdtHours !== null
      ? recomputeMdtReconciliation_(sysMdtHours, totalShiftMin)
      : targetItem.reconciliation;

    // 1. 写入 Database_Shift -> Shift_Records（主库先落地，防止后续部分失败丢失结构化记录）
    var shiftSs = SpreadsheetApp.openById(UPDT_TOP5_SHIFT_SS_ID);
    var shiftWs = shiftSs.getSheetByName(UPDT_TOP5_SHIFT_SHEET_NAME);
    if (!shiftWs) {
      return JSON.stringify({ ok: false, error: '未找到主库工作表 ' + UPDT_TOP5_SHIFT_SHEET_NAME });
    }
    var recordId = generateUpdtShiftRecordId_();
    var shiftRow = buildShiftRecordRow_(clean, access.displayName, recordId);
    shiftWs.appendRow(shiftRow);

    // 2. 同步回写 Sheet1 H 列（交班记录）与 J 列（MDT 对账结论）
    ws.getRange(targetItem.rowNumber, cols.handover + 1).setValue(mergedHandover);
    if (sysMdtHours !== null) {
      ws.getRange(targetItem.rowNumber, cols.reconciliation + 1).setValue(newReconciliation);
    }

    var updatedRow = {
      rowNumber: targetItem.rowNumber,
      date: targetItem.date,
      workshop: targetItem.workshop,
      machineType: targetItem.machineType,
      machineNo: targetItem.machineNo,
      updt: targetItem.updt,
      mdtSummary: targetItem.mdtSummary,
      cycleAlarm: targetItem.cycleAlarm,
      handover: mergedHandover,
      sdmFollowup: targetItem.sdmFollowup,
      reconciliation: newReconciliation,
      isLeak: newReconciliation.indexOf('漏报') !== -1,
      hasBackfill: mergedHandover.indexOf('[早班补录]') !== -1
    };

    return JSON.stringify({
      ok: true,
      recordId: recordId,
      updatedRow: updatedRow
    });
  } catch (e) {
    return JSON.stringify({ ok: false, error: '提交补录失败：' + e.toString() });
  } finally {
    if (locked) {
      try { lock.releaseLock(); } catch (ignore) {}
    }
  }
}
