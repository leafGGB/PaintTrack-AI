'use client';

import { useCallback, useEffect, useState } from 'react';
import { loadAdminSettings } from '@/lib/adminSettingsData';

const card = 'min-w-0 rounded-2xl border border-slate-200 bg-white p-6';
const button = 'rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-900 hover:border-slate-900 hover:bg-slate-100 focus:border-slate-900 focus:outline-none focus:ring-1 focus:ring-slate-900 disabled:opacity-50';
const badge = 'inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium';
const badgeOk = `${badge} bg-slate-100 text-slate-900`;
const badgeWarn = `${badge} bg-amber-100 text-amber-800`;
const badgeBad = `${badge} bg-rose-100 text-rose-700`;
const badgeMuted = `${badge} bg-slate-100 text-slate-600`;

function formatTime(value) {
  if (!value) return '—';
  // 固定 UTC 呈现，避免服务端/客户端本地时区差异导致水合不一致。
  return `${value.slice(0, 16).replace('T', ' ')} UTC`;
}

const nodeEnvLabels = { development: '开发', production: '生产', test: '测试', unknown: '未识别' };

// 跨页面切换时保留上次成功结果（仅存本标签页内存，刷新浏览器即失效）：
// 切回本页先用它渲染，同时后台重新自检；自检失败即丢弃缓存并显示错误态。
let lastSettings = null;

function useSettings() {
  const [state, setState] = useState(lastSettings ?? { status: 'loading', data: null });

  const load = useCallback(async signal => {
    if (!lastSettings) setState({ status: 'loading', data: null });
    try {
      const data = await loadAdminSettings({ signal });
      if (!signal?.aborted) {
        lastSettings = { status: 'ready', data };
        setState(lastSettings);
      }
    } catch {
      if (!signal?.aborted) {
        lastSettings = null;
        setState({ status: 'error', data: null });
      }
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal);
    return () => controller.abort();
  }, [load]);

  return { ...state, retry: () => load() };
}

function CheckBadge({ check }) {
  if (!check.present) return <span className={badgeWarn}>对象不存在</span>;
  if (check.matchesExpectation) {
    return check.expected === 'granted'
      ? <span className={badgeOk}>已授予</span>
      : <span className={badgeOk}>按预期拒绝</span>;
  }
  return check.expected === 'granted'
    ? <span className={badgeBad}>缺失</span>
    : <span className={badgeBad}>越权</span>;
}

function CheckList({ title, hint, checks }) {
  if (!checks.length) return null;
  return <div className="mt-5">
    <h3 className="text-sm font-semibold text-slate-800">{title}</h3>
    <p className="mt-1 text-xs leading-6 text-slate-500">{hint}</p>
    <ul className="mt-3 divide-y divide-slate-100">
      {checks.map(check => <li key={check.key} className="flex flex-wrap items-start justify-between gap-3 py-2.5">
        <div className="min-w-0">
          <p className="text-sm text-slate-800">{check.label}</p>
          <p className="mt-0.5 break-all font-mono text-xs text-slate-500">{check.object}</p>
        </div>
        <CheckBadge check={check} />
      </li>)}
    </ul>
  </div>;
}

function SessionCard({ session }) {
  return <section className={card}>
    <h2 className="text-lg font-semibold text-slate-900">当前会话与门禁</h2>
    <p className="mt-2 text-sm leading-7 text-slate-600">
      本页只读展示本次管理员会话的门禁等级；不做任何设置写入，也不是环境变量或凭据编辑器。
    </p>
    <dl className="mt-5 grid gap-4 sm:grid-cols-2">
      <div><dt className="text-xs text-slate-500">角色</dt>
        <dd className="mt-1 text-sm text-slate-800">管理员（admin）</dd></div>
      <div><dt className="text-xs text-slate-500">认证等级</dt>
        <dd className="mt-1 text-sm text-slate-800">
          {session.authLevel === 'mfa' ? 'MFA 会话' : '仅密码会话'}
        </dd></div>
      <div><dt className="text-xs text-slate-500">MFA 验证时间</dt>
        <dd className="mt-1 text-sm text-slate-800">{formatTime(session.mfaVerifiedAt)}</dd></div>
      <div><dt className="text-xs text-slate-500">最近 step-up</dt>
        <dd className="mt-1 text-sm text-slate-800">{formatTime(session.stepUpVerifiedAt)}</dd></div>
    </dl>
    <p className="mt-4 rounded-xl bg-slate-50 p-3 text-xs leading-6 text-slate-600">
      自 2026-11-30 起，模型启停等后台端点只要求「管理员 + MFA 会话」，不再逐次要求 5 分钟内 step-up。
      {session.stepUpVerifiedAt ? '上面的 step-up 时间只是历史记录，不参与当前门禁判定。' : '因此该列长期为空属正常。'}
    </p>
  </section>;
}

function RuntimeCard({ runtime, drift }) {
  const projections = runtime.checks.filter(check => check.kind === 'projection');
  const grants = runtime.checks.filter(check => check.kind === 'direct' && check.expected === 'granted');
  const denials = runtime.checks.filter(check => check.kind === 'direct' && check.expected === 'denied');

  return <section className={card}>
    <h2 className="text-lg font-semibold text-slate-900">运行身份与权限自检</h2>
    <p className="mt-2 text-sm leading-7 text-slate-600">
      直接向数据库询问「当前运行身份到底被授了什么」。这几项一旦与预期不符，对应只读页会静默失败或越权，所以这里逐项列出。
    </p>
    <dl className="mt-4 flex flex-wrap gap-x-8 gap-y-2 text-xs text-slate-600">
      <div className="flex gap-2"><dt>运行角色</dt><dd className="font-mono text-slate-800">{runtime.roleName}</dd></div>
      <div className="flex gap-2"><dt>数据库</dt><dd className="font-mono text-slate-800">{runtime.databaseName}</dd></div>
      <div className="flex gap-2"><dt>服务端版本</dt><dd className="font-mono text-slate-800">{runtime.serverVersion}</dd></div>
    </dl>
    {drift.length ? <p role="alert" className="mt-4 rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm leading-6 text-rose-700">
      有 {drift.length} 项权限与预期不符：{drift.map(check => check.label).join('、')}。请先核对迁移与授权脚本，不要在此基础上继续排查页面。
    </p> : null}
    <CheckList title="应当具备的只读投影" hint="缺一项，对应后台只读页就会 42501 并降级为 503。"
      checks={projections} />
    <CheckList title="应当具备的基础表直读" hint="后台只读页直接查询的白名单列或表。"
      checks={grants} />
    <CheckList title="应当仍然拒绝的直读" hint="这些表/账本只能经受控函数访问；此处显示「越权」说明运行身份的权限被意外放大。"
      checks={denials} />
  </section>;
}

// ACL 里的权限名太长，表格里用单字母；完整名放到 title 上，不牺牲可读性。
const privilegeShort = {
  SELECT: 'S', INSERT: 'I', UPDATE: 'U', DELETE: 'D', TRUNCATE: 'T',
  REFERENCES: 'R', TRIGGER: 'G', EXECUTE: 'X', USAGE: 'Us',
};

function RolesCard({ roles }) {
  const { objects, roles: roleList, flags, runtimeWrites, scope } = roles;
  const dangers = flags.filter(flag => flag.severity === 'danger');
  const warnings = flags.filter(flag => flag.severity !== 'danger');

  return <section className={card}>
    <h2 className="text-lg font-semibold text-slate-900">本库角色权限矩阵</h2>
    <p className="mt-2 text-sm leading-7 text-slate-600">
      上一块只回答「我这个身份有什么」。这里直接读 {scope.objectCount} 个关键对象的 ACL（`pg_class.relacl` / `pg_proc.proacl`），
      回答「本库里还有谁拿着什么」——包括不该拿的。角色名来自数据库，不是页面写死的清单；
      权限顺序固定为 读 / 插 / 改 / 删 / 清空 / 引用 / 触发器 / 执行。
    </p>

    {flags.length ? <ul className="mt-4 space-y-2">
      {dangers.map(flag => <li key={flag.code + (flag.role || '')}
        className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm leading-6 text-rose-700">
        <span className="font-mono text-xs">{flag.code}</span> {flag.message}
      </li>)}
      {warnings.map(flag => <li key={flag.code + (flag.role || '')}
        className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm leading-6 text-amber-800">
        <span className="font-mono text-xs">{flag.code}</span> {flag.message}
      </li>)}
    </ul> : <p className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm leading-6 text-slate-900">
      本库未发现越权、账本写权限或对象缺失。
    </p>}

    {roleList.length ? <div className="mt-5 overflow-x-auto">
      <table className="w-full min-w-[720px] border-collapse text-sm">
        <thead>
          <tr className="text-left text-xs text-slate-500">
            <th className="sticky left-0 z-10 bg-white p-2 font-medium">被检对象</th>
            {roleList.map(role => <th key={role.name} className="p-2 align-top font-medium">
              {role.familyLabel}
              <span className="mt-0.5 block break-all font-mono text-[10px] font-normal text-slate-400">{role.name}</span>
            </th>)}
          </tr>
        </thead>
        <tbody>
          {objects.map(object => <tr key={object.key} className="border-t border-slate-100 align-top">
            <td className="sticky left-0 z-10 bg-white p-2">
              <span className="text-slate-800">{object.label}</span>
              <span className="mt-0.5 block break-all font-mono text-[10px] text-slate-400">{object.ident}</span>
              {object.present ? null : <span className={`${badgeWarn} mt-1`}>对象不存在</span>}
            </td>
            {roleList.map(role => {
              const grant = role.grants.find(item => item.key === object.key);
              return <td key={role.name} className="p-2">
                {grant
                  ? grant.privileges.map(privilege => <span key={privilege} title={privilege}
                    className={`${badge} mr-1 bg-slate-100 font-mono text-slate-700`}>
                    {privilegeShort[privilege] || privilege}
                  </span>)
                  : <span className="text-slate-300">—</span>}
              </td>;
            })}
          </tr>)}
        </tbody>
      </table>
    </div> : <p className="mt-4 text-sm text-slate-600">本库没有任何角色在被检对象上持有权限。</p>}

    <p className="mt-3 text-xs leading-6 text-slate-500">
      S 读 · I 插 · U 改 · D 删 · T 清空 · R 引用 · G 触发器 · X 执行。只列被检对象，未列入的表不在本矩阵内。
    </p>
    {runtimeWrites.length ? <p className="mt-2 rounded-xl bg-slate-50 p-3 text-xs leading-6 text-slate-600">
      运行身份仍持有写权限（如实陈列，未按越权处理）：
      {runtimeWrites.map(item => <span key={item.key} className="ml-1 font-mono">
        {item.label}({item.privileges.join('/')})
      </span>)}
    </p> : null}
  </section>;
}

function SwitchesCard({ switches, configurations }) {  return <section className={card}>
    <h2 className="text-lg font-semibold text-slate-900">本地开关与配置摘要</h2>
    <p className="mt-2 text-sm leading-7 text-slate-600">
      只显示开关是否开启、连接是否已配置；环境变量取值、连接串与凭据一律不出现在响应里。
    </p>
    <ul className="mt-4 divide-y divide-slate-100">
      {switches.map(item => <li key={item.key} className="flex flex-wrap items-start justify-between gap-3 py-2.5">
        <div className="min-w-0">
          <p className="text-sm text-slate-800">{item.label}</p>
          <p className="mt-0.5 text-xs text-slate-500">{item.hint}</p>
        </div>
        <span className={item.enabled ? badgeWarn : badgeMuted}>{item.enabled ? '已开启' : '未开启'}</span>
      </li>)}
    </ul>
    {configurations.length ? <div className="mt-5">
      <h3 className="text-sm font-semibold text-slate-800">连接与存储</h3>
      <ul className="mt-3 divide-y divide-slate-100">
        {configurations.map(item => <li key={item.key} className="flex flex-wrap items-center justify-between gap-3 py-2.5">
          <p className="text-sm text-slate-800">{item.label}</p>
          <span className={item.configured ? badgeOk : badgeMuted}>{item.configured ? '已配置' : '未配置'}</span>
        </li>)}
      </ul>
    </div> : null}
  </section>;
}

function SettingsBody({ state, retry }) {
  if (state.status === 'loading') {
    return <p role="status" className={`${card} mt-6 text-sm text-slate-600`}>正在读取系统状态……</p>;
  }
  if (state.status === 'error') {
    return <div className={`${card} mt-6`}>
      <p role="alert" className="text-sm text-rose-700">暂时无法读取系统设置。若迁移尚未应用，此处会整体不可用。</p>
      <button type="button" className={`${button} mt-3`} onClick={retry}>重试</button>
    </div>;
  }
  const { data } = state;
  const drift = data.runtime.checks.filter(check => !check.matchesExpectation);
  return <>
    <section className={`${card} mt-6`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold text-slate-900">环境</h2>
        <span className={data.nodeEnv === 'production' ? badgeWarn : badgeMuted}>{nodeEnvLabels[data.nodeEnv] || data.nodeEnv}</span>
      </div>
      <p className="mt-2 text-sm leading-7 text-slate-600">
        自检快照时间 {formatTime(data.asOf)}。本页展示的是进程与数据库的真实状态，不缓存、不接受写入。
      </p>
    </section>
    <div className="mt-6 grid gap-6 lg:grid-cols-2">
      <SessionCard session={data.session} />
      <SwitchesCard switches={data.switches} configurations={data.configurations} />
    </div>
    <div className="mt-6"><RuntimeCard runtime={data.runtime} drift={drift} /></div>
    <div className="mt-6"><RolesCard roles={data.roles} /></div>
    <p className="mt-6 text-xs leading-6 text-slate-500">
      本页不提供任何写操作：修改运行授权必须走迁移与授权脚本，修改开关必须改部署环境变量。以此处为准做手工改库会绕过审计与最小权限边界。
    </p>
  </>;
}

// 命名导出供渲染门禁使用（与 AdminTasks 的 AdminTasksView 同样理由：不启动数据读取）。
export { RolesCard };

export default function AdminSettings() {
  const settings = useSettings();
  return <section className="min-w-0">
    <header className="rounded-2xl border border-slate-200 bg-white p-8">
      <span className="rounded-full border border-slate-300 bg-slate-50 px-3 py-1 text-xs font-medium text-slate-900">只读</span>
      <h1 className="mt-5 text-2xl font-semibold text-slate-900">系统设置</h1>
      <p className="mt-4 max-w-2xl text-sm leading-7 text-slate-600">
        运营策略配置尚未开放写入；这里不是环境变量或凭据编辑器，而是当前会话门禁、运行身份授权与本地开关的真实摘要。
      </p>
    </header>
    <SettingsBody state={settings} retry={settings.retry} />
  </section>;
}
