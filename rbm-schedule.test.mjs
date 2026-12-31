import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const rbm = require('./RBM_ScheduleBackend.js');

function buildSampleUserIdRows() {
  const h1 = new Array(65).fill('');
  const h2 = new Array(65).fill('');
  h1[0] = 'SAPID328*****'; h2[0] = 'SAPID';
  h2[1] = 'NAME';
  h2[2] = 'PWD';
  h1[6] = 'OTHER1'; h2[6] = '工序';
  h2[9] = 'GMail';
  h1[14] = 'EDS'; h2[14] = '工序';
  h1[32] = 'OTHER2'; h2[32] = '工序';
  h1[49] = 'OTHER3'; h2[49] = '工序';
  h1[64] = 'RBM'; h2[64] = 'RBM提醒角色';

  const makeRow = (id, name, email, edsProc, role, otherProc = 'TF') => {
    const r = new Array(65).fill('');
    r[0] = id; r[1] = name; r[2] = 'REDACTED';
    r[6] = otherProc; r[9] = email; r[14] = edsProc;
    r[32] = otherProc; r[49] = otherProc; r[64] = role;
    return r;
  };

  return [
    h1, h2,
    makeRow('33017', '范朝锋', 'chaofeng_fan@colpal.com', 'INJ', '计划员'),
    makeRow('68680', '季勇', 'yong_ji@colpal.com', 'INJ', '工程师'),
    makeRow('69063', '赵阳', 'kelland_zhao@colpal.com', 'INJ', '经理'),
    makeRow('33677', '林飞', 'fei_lin@colpal.com', 'INJ', '模具抄送'),
    makeRow('99901', '张TF', 'tf@colpal.com', 'TF', '计划员'),
    makeRow('99902', '王ALL', 'all@colpal.com', 'ALL', '经理'),
    makeRow('99903', '李无角色', 'norole@colpal.com', 'INJ', '')
  ];
}

function buildSampleDevicesMap() {
  return {
    'H1FCS005_常规保养': {
      configKey: 'H1FCS005_常规保养',
      machine: 'H1FCS005',
      workshop: 'TB1',
      level: '常规保养',
      strategyType: 'FCS & ENG',
      status: '在用',
      remInterval: 4000,
      fullInterval: 4500,
      durConfig: '[80,32]',
      oddEvenConfig: '[2,1]'
    },
    'H1HTA951_常规保养': {
      configKey: 'H1HTA951_常规保养',
      machine: 'H1HTA951',
      workshop: 'TB1',
      level: '常规保养',
      strategyType: '6AX',
      status: '在用',
      remInterval: 4000,
      fullInterval: 4500,
      durConfig: '16',
      oddEvenConfig: ''
    }
  };
}

function makeLedgerRow(overrides) {
  return Object.assign({
    rowIndex: 0,
    sheetRow: 2,
    roundId: 'H1FCS005_常规保养_R3',
    configKey: 'H1FCS005_常规保养',
    rowRole: '主机',
    assetNo: 'H1FCS005',
    auxObjNo: 'H1FCS005',
    roundNo: 3,
    level: '常规保养',
    strategyType: 'FCS & ENG',
    duration: 32,
    adjustScale: '',
    effectiveDuration: 32,
    type1: 'FCS',
    type2: 'NA',
    autoType: '6AX',
    triggerDate: '2026-11-01',
    triggerReason: '运行小时>=4000',
    d0: '2026-11-15',
    planDate: '2026-11-22',
    needAdjust: '',
    adjustDate: '',
    cumDelayDays: '',
    approvalNote: '',
    status: '待确认',
    isOverdue: '是',
    overdueDays: 45,
    alertLevel: 'D+30(经理)',
    dynamicFlag: '',
    actualDoneDate: '',
    syncStatus: '',
    cancelNote: ''
  }, overrides);
}

describe('RBM_ScheduleBackend 权限与 RBAC', () => {
  const rows = buildSampleUserIdRows();

  it('按 EDS 工序与 RBM提醒角色识别四类角色', () => {
    const planner = rbm.rbmWebResolveUserAccess_(rows, '33017', '', '', 'INJ');
    assert.equal(planner.allowed, true);
    assert.equal(planner.role, '计划员');
    assert.equal(planner.canConfirm, true);
    assert.equal(planner.canApprove, false);
    assert.equal(planner.canCancel, true);
    assert.equal(planner.canSync, true);

    const mgr = rbm.rbmWebResolveUserAccess_(rows, '', '赵阳', '', 'INJ');
    assert.equal(mgr.allowed, true);
    assert.equal(mgr.isManager, true);
    assert.equal(mgr.canApprove, true);

    const eng = rbm.rbmWebResolveUserAccess_(rows, '68680', '季勇', '', 'INJ');
    assert.equal(eng.allowed, true);
    assert.equal(eng.canConfirm, false);
    assert.equal(eng.canActivate, true);

    const mold = rbm.rbmWebResolveUserAccess_(rows, '33677', '林飞', '', 'INJ');
    assert.equal(mold.allowed, true);
    assert.equal(mold.canConfirm, false);
    assert.equal(mold.canActivate, false);
  });

  it('传入非空未授权 edsId/edsName 时严禁回退共享邮箱', () => {
    const denied1 = rbm.rbmWebResolveUserAccess_(rows, '00000', '陌生人', 'kelland_zhao@colpal.com', 'INJ');
    assert.equal(denied1.allowed, false);

    const denied2 = rbm.rbmWebResolveUserAccess_(rows, '99903', '李无角色', 'kelland_zhao@colpal.com', 'INJ');
    assert.equal(denied2.allowed, false);
  });

  it('edsId 与 edsName 均为空时回退 sessionEmail；ALL 工序允许访问 INJ；TF 拒绝访问 INJ', () => {
    const fallback = rbm.rbmWebResolveUserAccess_(rows, '', '', 'chaofeng_fan@colpal.com', '');
    assert.equal(fallback.allowed, true);
    assert.equal(fallback.sapId, '33017');

    const allProc = rbm.rbmWebResolveUserAccess_(rows, '99902', '王ALL', '', 'INJ');
    assert.equal(allProc.allowed, true);

    const tfUser = rbm.rbmWebResolveUserAccess_(rows, '99901', '张TF', '', 'INJ');
    assert.equal(tfUser.allowed, false);
  });
});

describe('RBM_ScheduleBackend 仪表盘聚合与 KPI', () => {
  it('按轮次ID分组主机与配套行，准确统计 KPI 且排除未投产跑满计数', () => {
    const devices = [
      { configKey: 'H1FCS005_常规保养', machine: 'H1FCS005', workshop: 'TB1', level: '常规保养', strategyType: 'FCS & ENG', status: '在用', durConfig: '[80,32]' },
      { configKey: 'H1FCS013_常规保养', machine: 'H1FCS013', workshop: 'TB1', level: '常规保养', strategyType: 'FCS & ENG', status: '未投产', durConfig: '[80,32]' }
    ];
    const statusRows = [
      { configKey: 'H1FCS005_常规保养', machine: 'H1FCS005', workshop: 'TB1', level: '常规保养', strategyType: 'FCS & ENG', hitFullInterval: '是', roundStatus: '待确认' },
      { configKey: 'H1FCS013_常规保养', machine: 'H1FCS013', workshop: 'TB1', level: '常规保养', strategyType: 'FCS & ENG', hitFullInterval: '是', roundStatus: '未投产' }
    ];
    const ledgerRows = [
      makeLedgerRow({ roundId: 'R1', rowRole: '主机', status: '待确认', isOverdue: '是', overdueDays: 40, dynamicFlag: '待经理审批' }),
      makeLedgerRow({ roundId: 'R1', rowRole: '模具', assetNo: 'M101', auxObjNo: 'M101', type1: 'NA', type2: 'NA', autoType: 'NA', status: '待确认' }),
      makeLedgerRow({ roundId: 'R2', rowRole: '主机', status: '已排程', isOverdue: '是', overdueDays: 35, syncStatus: '已插入_2026' })
    ];

    const model = rbm.rbmWebBuildDashboardModel_({
      devices, statusRows, ledgerRows, cfg: { WRITE_TO_PMPLAN: 'FALSE', DELAY_APPROVAL_DAYS: '30' }
    });
    assert.equal(model.shadowMode, true);
    assert.equal(model.kpis.pendingCount, 1);
    assert.equal(model.kpis.severeOverdueCount, 2);
    assert.equal(model.kpis.pendingSevereCount, 1);
    assert.equal(model.kpis.scheduledSevereCount, 1);
    assert.equal(model.kpis.pendingApprovalCount, 1);
    assert.equal(model.kpis.hitFullCount, 1);
    assert.equal(model.kpis.uncommissionedCount, 1);
    assert.equal(model.pendingRounds[0].siblingCount, 2);
  });

  it('devicesStatus 为已排程和待确认设备透出 scheduledDate 与 activeNeedAdjust', () => {
    const devices = [
      { configKey: 'E0EN0013_常规保养', machine: 'E0EN0013', workshop: 'TB1', level: '常规保养', strategyType: 'FCS & ENG', status: '在用', durConfig: '[80,32]' },
      { configKey: 'H1FCS005_常规保养', machine: 'H1FCS005', workshop: 'TB1', level: '常规保养', strategyType: 'FCS & ENG', status: '在用', durConfig: '[80,32]' },
      { configKey: 'H1HTA951_常规保养', machine: 'H1HTA951', workshop: 'TB1', level: '常规保养', strategyType: '6AX', status: '在用', durConfig: '16' },
      { configKey: 'H1FCS013_常规保养', machine: 'H1FCS013', workshop: 'TB1', level: '常规保养', strategyType: 'FCS & ENG', status: '未投产', durConfig: '[80,32]' }
    ];
    const statusRows = [
      { configKey: 'E0EN0013_常规保养', machine: 'E0EN0013', workshop: 'TB1', level: '常规保养', strategyType: 'FCS & ENG', hitFullInterval: '是', roundStatus: '已排程' },
      { configKey: 'H1FCS005_常规保养', machine: 'H1FCS005', workshop: 'TB1', level: '常规保养', strategyType: 'FCS & ENG', hitFullInterval: '是', roundStatus: '待确认' },
      { configKey: 'H1HTA951_常规保养', machine: 'H1HTA951', workshop: 'TB1', level: '常规保养', strategyType: '6AX', hitFullInterval: '否', roundStatus: '待确认' },
      { configKey: 'H1FCS013_常规保养', machine: 'H1FCS013', workshop: 'TB1', level: '常规保养', strategyType: 'FCS & ENG', hitFullInterval: '否', roundStatus: '未投产' }
    ];
    const ledgerRows = [
      makeLedgerRow({ roundId: 'RS1', configKey: 'E0EN0013_常规保养', assetNo: 'E0EN0013', status: '已排程', needAdjust: '是', adjustDate: '2027-01-22' }),
      makeLedgerRow({ roundId: 'RS2', configKey: 'H1FCS005_常规保养', assetNo: 'H1FCS005', status: '待确认', needAdjust: '否', planDate: '2027-01-15' }),
      makeLedgerRow({ roundId: 'RS3', configKey: 'H1HTA951_常规保养', assetNo: 'H1HTA951', status: '待确认', needAdjust: '', adjustDate: '' })
    ];
    const model = rbm.rbmWebBuildDashboardModel_({
      devices, statusRows, ledgerRows, cfg: { WRITE_TO_PMPLAN: 'FALSE', DELAY_APPROVAL_DAYS: '30' }
    });
    const byKey = Object.fromEntries(model.devicesStatus.map(d => [d.configKey, d]));
    assert.equal(byKey['E0EN0013_常规保养'].scheduledDate, '2027-01-22');
    assert.equal(byKey['E0EN0013_常规保养'].activeNeedAdjust, '是');
    assert.equal(byKey['H1FCS005_常规保养'].scheduledDate, '2027-01-15');
    assert.equal(byKey['H1FCS005_常规保养'].activeNeedAdjust, '否');
    assert.equal(byKey['H1HTA951_常规保养'].scheduledDate, '');
    assert.equal(byKey['H1FCS013_常规保养'].scheduledDate, '');
  });
});

describe('RBM_ScheduleBackend 排程确认、审批、取消与启用', () => {
  const planner = { sapId: '33017', name: '范朝锋', role: '计划员', canConfirm: true, canApprove: false, canCancel: true, canActivate: true, isManager: false };
  const manager = { sapId: '69063', name: '赵阳', role: '经理', canConfirm: true, canApprove: true, canCancel: true, canActivate: true, isManager: true };
  const devicesMap = buildSampleDevicesMap();
  const cfg = { DELAY_APPROVAL_DAYS: '30' };

  it('正常排程确认自动继承给空白配套行并支持切换大轮时长', () => {
    const ledger = [
      makeLedgerRow({ roundId: 'H1FCS005_常规保养_R3', rowRole: '主机', d0: '2026-12-01', planDate: '2026-12-10', duration: 32 }),
      makeLedgerRow({ roundId: 'H1FCS005_常规保养_R3', rowRole: '模具', assetNo: 'M1', auxObjNo: 'M1', d0: '2026-12-01', planDate: '2026-12-10', duration: 32 })
    ];
    const res = rbm.rbmWebApplyConfirmToLedger_(ledger, devicesMap, {
      roundId: 'H1FCS005_常规保养_R3',
      needAdjust: '是',
      adjustDate: '2026-12-20',
      adjustScale: '改大轮',
      reason: '窗口充足直接做大轮'
    }, planner, cfg, '2026-12-30 10:00:00');
    assert.equal(res.ok, true);
    assert.equal(res.needsApproval, false);
    assert.equal(res.effectiveDuration, 80);
    assert.equal(res.rows[0].cumDelayDays, 19);
    assert.equal(res.rows[1].needAdjust, '是');
    assert.equal(res.rows[1].adjustDate, '2026-12-20');
    assert.equal(res.rows[1].effectiveDuration, 80);
  });

  it('固定时长机型拒绝调整大小轮', () => {
    const ledger = [
      makeLedgerRow({ roundId: 'H1HTA951_常规保养_R1', configKey: 'H1HTA951_常规保养', assetNo: 'H1HTA951', strategyType: '6AX', duration: 16 })
    ];
    const res = rbm.rbmWebApplyConfirmToLedger_(ledger, devicesMap, {
      roundId: 'H1HTA951_常规保养_R1', needAdjust: '否', adjustScale: '改大轮'
    }, planner, cfg, '2026-12-30 10:00:00');
    assert.equal(res.ok, false);
    assert.match(res.error, /固定保养时长/);
  });

  it('超30天延期提交时要求必填原因，且保持 approvalNote 为空并打上待经理审批标记', () => {
    const ledger = [makeLedgerRow({ d0: '2026-11-01', planDate: '2026-11-22' })];
    const failRes = rbm.rbmWebApplyConfirmToLedger_(ledger, devicesMap, {
      roundId: 'H1FCS005_常规保养_R3', needAdjust: '是', adjustDate: '2026-12-10', adjustScale: '不调整', reason: ''
    }, planner, cfg, '2026-12-30 10:00:00');
    assert.equal(failRes.ok, false);

    const okRes = rbm.rbmWebApplyConfirmToLedger_(ledger, devicesMap, {
      roundId: 'H1FCS005_常规保养_R3', needAdjust: '是', adjustDate: '2026-12-10', adjustScale: '不调整', reason: '订单满负荷申请顺延'
    }, planner, cfg, '2026-12-30 10:00:00');
    assert.equal(okRes.ok, true);
    assert.equal(okRes.needsApproval, true);
    assert.equal(okRes.rows[0].approvalNote, '');
    assert.match(okRes.rows[0].dynamicFlag, /待经理审批/);
    assert.match(okRes.rows[0].cancelNote, /订单满负荷申请顺延/);

    // 同步计划必须拦截该待审批轮次
    const syncPlan = rbm.rbmWebBuildPendingPmPlanRows_(okRes.rows, cfg, devicesMap);
    assert.equal(syncPlan.toInsert.length, 0);
    assert.equal(syncPlan.blockedList.length, 1);
  });

  it('连续2轮小轮触发审批拦截；经理批准后放行，驳回时清空确认日期', () => {
    const ledger = [
      makeLedgerRow({ roundId: 'H1FCS005_常规保养_R2', roundNo: 2, status: '已完工', adjustScale: '改小轮', duration: 80, effectiveDuration: 32, d0: '2026-08-01' }),
      makeLedgerRow({ roundId: 'H1FCS005_常规保养_R3', roundNo: 3, status: '待确认', d0: '2026-12-20', planDate: '2026-12-28', duration: 80 })
    ];
    const submit = rbm.rbmWebApplyConfirmToLedger_(ledger, devicesMap, {
      roundId: 'H1FCS005_常规保养_R3', needAdjust: '否', adjustScale: '改小轮', reason: '停机窗口不足'
    }, planner, cfg, '2026-12-30 10:00:00');
    assert.equal(submit.ok, true);
    assert.equal(submit.needsApproval, true);
    assert.match(submit.rows[1].dynamicFlag, /连续小轮/);

    const blocked = rbm.rbmWebBuildPendingPmPlanRows_(submit.rows, cfg, devicesMap);
    assert.equal(blocked.blockedList.length, 1);

    // 计划员无权审批
    const badApr = rbm.rbmWebApplyManagerDecision_(submit.rows, {
      roundId: 'H1FCS005_常规保养_R3', decision: 'approve', comment: '越权'
    }, planner, '2026-12-30 11:00:00');
    assert.equal(badApr.ok, false);

    // 经理批准后放行
    const apr = rbm.rbmWebApplyManagerDecision_(submit.rows, {
      roundId: 'H1FCS005_常规保养_R3', decision: 'approve', comment: '同意本期改小轮'
    }, manager, '2026-12-30 11:00:00');
    assert.equal(apr.ok, true);
    assert.match(apr.rows[1].approvalNote, /69063\/赵阳/);
    assert.doesNotMatch(apr.rows[1].dynamicFlag, /待经理审批/);
    const unblocked = rbm.rbmWebBuildPendingPmPlanRows_(apr.rows, cfg, devicesMap);
    assert.equal(unblocked.toInsert.length, 1);
    assert.equal(unblocked.blockedList.length, 0);

    // 驳回必须填写意见且清空原确认日期
    const rejFail = rbm.rbmWebApplyManagerDecision_(submit.rows, {
      roundId: 'H1FCS005_常规保养_R3', decision: 'reject', comment: ''
    }, manager, '2026-12-30 11:00:00');
    assert.equal(rejFail.ok, false);

    const rejOk = rbm.rbmWebApplyManagerDecision_(submit.rows, {
      roundId: 'H1FCS005_常规保养_R3', decision: 'reject', comment: '请改回大轮'
    }, manager, '2026-12-30 11:00:00');
    assert.equal(rejOk.ok, true);
    assert.equal(rejOk.rows[1].needAdjust, '');
    assert.equal(rejOk.rows[1].approvalNote, '');
    assert.doesNotMatch(rejOk.rows[1].dynamicFlag, /待经理审批/);
  });

  it('取消本轮保留 D0；新机投产启用校验格式与原状态', () => {
    const ledger = [
      makeLedgerRow({ d0: '2026-11-15', dynamicFlag: '待经理审批' }),
      makeLedgerRow({ rowRole: '模具', assetNo: 'M1', auxObjNo: 'M1', d0: '2026-11-15' })
    ];
    const cc = rbm.rbmWebApplyCancelRound_(ledger, {
      roundId: 'H1FCS005_常规保养_R3', reason: '重新评估排期'
    }, planner, '2026-12-30 12:00:00');
    assert.equal(cc.ok, true);
    assert.equal(cc.rows[0].status, '已取消');
    assert.equal(cc.rows[1].status, '已取消');
    assert.equal(cc.rows[0].d0, '2026-11-15');

    const devHeaders = ['配置键', '机台号', '设备状态', '计时基准日期班次', '备注'];
    const devRows = [
      devHeaders,
      ['H1FCS013_常规保养', 'H1FCS013', '未投产', '', '实物到位']
    ];
    const badAct = rbm.rbmWebApplyActivateMachine_(devRows, {
      configKey: 'H1FCS013_常规保养', baseDateShift: '2027-01-05'
    }, planner, '2026-12-30 12:00:00');
    assert.equal(badAct.ok, false);

    const okAct = rbm.rbmWebApplyActivateMachine_(devRows, {
      configKey: 'H1FCS013_常规保养', baseDateShift: '2027-01-05_2', note: 'SAT 完成'
    }, planner, '2026-12-30 12:00:00');
    assert.equal(okAct.ok, true);
    assert.equal(okAct.nextStatus, '在用');
    assert.equal(okAct.baseDateShift, '2027-01-05_2');
  });

  it('主计划合并去重同时合并 K/L/M 设备类型与 U 列选择机台', () => {
    const existing = [
      new Array(21).fill(''),
      ['WK02', 'TB1', 'INJ', '2027-01-08', '08:00:00', 'H1FCS005', 80, '', '', '', 'FCS', 'NA', 'NA', '', '', '', '', '', '', '', 'H1FCS005']
    ];
    const row21 = new Array(21).fill('');
    row21[3] = '2027-01-08'; row21[5] = 'H1FCS005';
    row21[10] = '6AX'; row21[11] = 'NA'; row21[12] = 'NA'; row21[20] = 'V101';
    const ops = rbm.rbmWebPlanMasterUpdates_(existing, [{ row21 }]);
    assert.deepEqual(ops.updates[2], ['FCS', '6AX', 'NA']);
    assert.equal(ops.colUUpdates[2], 'H1FCS005/V101');
  });
});

describe('前端脚本语法校验', () => {
  it('RBM_Schedule-js.html 可通过 vm.Script 语法解析', () => {
    const html = fs.readFileSync('./RBM_Schedule-js.html', 'utf8');
    const js = html.replace(/^\uFEFF/, '').replace(/<\/?script[^>]*>/gi, '');
    assert.doesNotThrow(() => new vm.Script(js, { filename: 'RBM_Schedule-js.html' }));
  });
  it('RBM_ScheduleBackend.js 可通过 vm.Script 语法解析', () => {
    const src = fs.readFileSync('./RBM_ScheduleBackend.js', 'utf8');
    assert.doesNotThrow(() => new vm.Script(src, { filename: 'RBM_ScheduleBackend.js' }));
  });
  it('RBM_Schedule.html 使用全站标准 Colgate 抬头与欢迎条', () => {
    const html = fs.readFileSync('./RBM_Schedule.html', 'utf8');
    assert.match(html, /navbar navbar-expand-lg bg-nav/);
    assert.match(html, /<\?!=include\("ColgateLogo"\);\?>/);
    assert.match(html, /class="welcome-bar"/);
    assert.match(html, /id="name"/);
    assert.doesNotMatch(html, /rbm-topbar/);
  });
});
