/**
 * QQ 机器人配置面板 — 必要配置的 UI 编辑
 *
 * UI 复刻 DSW 通用设置（settings-form 原语）的视觉风格：
 * 左对齐设置列、0.5px 行分隔、label 13px/500、控件右置；
 * Switch 为 36×20 aria-checked 结构（thumb translateX 动画）；
 * 三值选择用分段控件（滑动指示器按段数/索引的 CSS 变量定位）；
 * 保存按钮为 DSW 反色主按钮（label-primary 底 + bg-layer-3 字）。
 *
 * 数据流：GET /qqbot/im-qqbot/config 回显当前生效配置（appSecret
 * 已由宿主剔除）→ 表单编辑 → dirty diff → POST 仅提交变更键 →
 * 宿主白名单 + Schema 校验 → 最小写入 profile patch → HMR 重载生效。
 *
 * 字段策略：只开放用户必要的配置；cwd 只读展示；超时与性能调优
 * 类字段走 profile patch / 环境变量。
 */
import { createElement, Fragment, useCallback, useEffect, useState, type CSSProperties, type ChangeEvent, type FormEvent, type ReactNode } from 'react';
import { BIND_CONFIG_PATH, PAUSE_PATH, type PauseActionResponse, type PauseStateWire, type PauseUpdateWire } from '../shared/bind-protocol.ts';

/** 访问控制配置（与 src/config.ts 的 AccessControlConfig 对应的局部投影） */
interface AccessControlWire {
  c2cMode: 'open' | 'allowlist' | 'disabled';
  c2cAllow: string[];
  groupMode: 'open' | 'allowlist' | 'disabled';
  groupAllow: string[];
}

/** 好感度档位规则（与 src/config.ts 的 favorability.rules 对应的局部投影） */
interface FavorabilityRuleWire {
  min?: number;
  prompt?: string;
}

/** 好感度配置（与 src/config.ts 的 favorability 对应的局部投影） */
interface FavorabilityWire {
  enabled?: boolean;
  basePrompt?: string;
  rules?: FavorabilityRuleWire[];
  everyXRounds?: number;
  maxDelta?: number;
  debugPassword?: string;
}

/** GET 回显的生效配置（appSecret 已剔除） */
type ConfigWire = {
  requireMention?: boolean;
  streaming?: boolean;
  showToolResults?: boolean;
  debug?: boolean;
  provider?: string;
  model?: string;
  preset?: string;
  groupPrompt?: string;
  directPrompt?: string;
  access?: AccessControlWire;
  favorability?: FavorabilityWire;
  cwd?: string;
};

/** 样式注入标记（幂等） */
const STYLE_ID = 'im-qqbot-config-panel-styles';

/** DSW 通用设置风格（settings-form / Switch / SegmentedControl 原语复刻） */
function useConfigPanelStyles(): void {
  useEffect(() => {
    if (typeof document === 'undefined') return;
    if (document.getElementById(STYLE_ID) !== null) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
.imqb2-form { display: flex; flex-direction: column; width: 100%; }
.imqb2-group-title {
  padding: 14px 0 2px; font-size: 12px; font-weight: 600; line-height: 18px;
  color: var(--dsw-alias-label-tertiary); text-transform: uppercase; letter-spacing: .04em;
}
.imqb2-field { display: flex; flex-direction: column; gap: 6px; padding: 12px 0; }
.imqb2-field + .imqb2-field { border-top: 0.5px solid var(--dsw-alias-border-l2); }
.imqb2-head { display: flex; align-items: center; gap: 8px; min-height: 28px; }
.imqb2-label {
  flex: 1; min-width: 0; font-size: 13px; font-weight: 500; line-height: 1.5;
  color: var(--dsw-alias-label-primary);
}
.imqb2-help { margin: 0; font-size: 12px; line-height: 1.6; color: var(--dsw-alias-label-secondary); }
.imqb2-hint { margin: 0; font-size: 12px; line-height: 1.5; color: var(--dsw-alias-label-tertiary); }
/* Switch（aria-checked 驱动，视觉态与无障碍态同源） */
.imqb2-switch {
  box-sizing: border-box; position: relative; flex: 0 0 auto;
  width: 36px; height: 20px; padding: 2px; border: 0; border-radius: 999px;
  background: var(--dsw-alias-border-l3); cursor: pointer; font: inherit;
}
.imqb2-switch[aria-checked='true'] { background: var(--dsw-alias-brand-primary); }
.imqb2-switch:disabled { cursor: default; opacity: 0.5; }
.imqb2-switch:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 2px;
}
.imqb2-switch-thumb {
  display: block; width: 16px; height: 16px; border-radius: 50%;
  background: var(--dsw-alias-switch-thumb, #ffffff);
  transition: transform 120ms ease;
}
.imqb2-switch[aria-checked='true'] .imqb2-switch-thumb {
  background: var(--dsw-alias-label-primary-foreground, #ffffff);
  transform: translateX(16px);
}
/* 输入（官方 fields.input 复刻） */
.imqb2-input {
  box-sizing: border-box; width: 100%; height: 34px; padding: 0 12px;
  border: 0.5px solid var(--dsw-alias-border-l4); border-radius: var(--dsw-radius-md, 8px);
  background: var(--dsw-alias-bg-layer-3); font: inherit; font-size: 13px; line-height: 1.5;
  color: var(--dsw-alias-label-primary); outline: none;
}
.imqb2-input:focus { outline: none; border-color: var(--dsw-alias-state-business-primary); }
.imqb2-input:disabled { color: var(--dsw-alias-label-tertiary); cursor: default; }
.imqb2-textarea { height: auto; min-height: 68px; padding: 8px 12px; resize: vertical; line-height: 1.5; }
/* 分段控件（官方 SegmentedControl 复刻：指示器按段数/索引定位） */
.imqb2-seg {
  position: relative; display: inline-grid; grid-auto-flow: column; grid-auto-columns: 1fr;
  gap: 2px; padding: 4px; border-radius: var(--dsw-radius-md, 8px);
  background: var(--dsw-alias-interactive-bg-hover);
}
.imqb2-seg-indicator {
  position: absolute; top: 4px; left: 4px;
  width: calc((100% - 8px - 2px * (var(--imqb2-seg-count) - 1)) / var(--imqb2-seg-count));
  height: calc(100% - 8px);
  border: 0; border-radius: var(--dsw-radius-sm, 6px);
  background: var(--dsw-alias-bg-layer-1);
  box-shadow: var(--dsw-elevation-soft, 0 1px 3px rgba(0,0,0,.08));
  transform: translateX(calc(var(--imqb2-seg-index) * (100% + 2px)));
  transition: transform 160ms ease;
  pointer-events: none;
}
.imqb2-seg-tab {
  box-sizing: border-box; position: relative; z-index: 1; height: 28px; padding: 0 16px;
  border: 0; border-radius: var(--dsw-radius-sm, 6px); background: transparent;
  color: var(--dsw-alias-label-secondary); font: inherit; font-size: 13px; line-height: 20px;
  font-weight: 500; white-space: nowrap; cursor: pointer; transition: color 120ms ease;
}
.imqb2-seg-tab:hover, .imqb2-seg-tab[aria-selected='true'] { color: var(--dsw-alias-label-primary); }
.imqb2-seg-tab:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: -2px;
}
/* 底栏（官方 SettingsForm.footer 复刻） */
.imqb2-footer { display: flex; align-items: center; gap: 8px; padding-top: 16px; }
.imqb2-note { flex: 1; min-width: 0; margin: 0; font-size: 12px; line-height: 1.5; color: var(--dsw-alias-label-tertiary); }
.imqb2-note--error { color: var(--dsw-alias-state-error-primary, var(--dsw-alias-label-error)); }
.imqb2-note--ok { color: var(--dsw-alias-label-secondary); }
.imqb2-save {
  appearance: none; flex: none; border: 1px solid transparent;
  border-radius: var(--dsw-radius-md, 8px); padding: 5px 14px;
  font: inherit; font-size: 13px; line-height: 1.5; cursor: pointer;
  background: var(--dsw-alias-label-primary); color: var(--dsw-alias-bg-layer-3);
}
.imqb2-save:disabled { opacity: 0.4; cursor: default; }
.imqb2-save:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 1px;
}
/* 好感度档位行 */
.imqb2-favrule {
  display: flex; flex-direction: column; gap: 6px;
  padding: 10px 0; border-top: 0.5px solid var(--dsw-alias-border-l2);
}
.imqb2-favrule-head { display: flex; align-items: center; gap: 8px; }
.imqb2-favrule-min { width: 96px; flex: none; }
.imqb2-favrule-del {
  margin-left: auto; flex: none; appearance: none; cursor: pointer;
  border: 0.5px solid var(--dsw-alias-border-l4); border-radius: var(--dsw-radius-md, 8px);
  background: transparent; color: var(--dsw-alias-label-secondary);
  font: inherit; font-size: 12px; line-height: 1.5; padding: 4px 10px;
}
.imqb2-favrule-del:hover { color: var(--dsw-alias-state-error-primary, #d93026); }
.imqb2-fav-add {
  width: 100%; margin-top: 8px; padding: 8px 12px; cursor: pointer;
  appearance: none; border: 1px dashed var(--dsw-alias-border-l4);
  border-radius: var(--dsw-radius-md, 8px); background: transparent;
  color: var(--dsw-alias-label-primary); font: inherit; font-size: 13px; line-height: 1.5;
}
.imqb2-fav-add:hover { background: var(--dsw-alias-interactive-bg-hover); }
.imqb2-fav-help { margin: 6px 0 0; font-size: 12px; line-height: 1.6; color: var(--dsw-alias-label-secondary); }
/* cwd 只读行 */
.imqb2-readonly { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; color: var(--dsw-alias-label-secondary); word-break: break-all; margin: 0; }
    `;
    document.head.appendChild(style);
    return () => { style.remove(); };
  }, []);
}

/** 开关（官方 Switch 原语结构：aria-checked 驱动视觉态） */
function Switch({ checked, label, onChange }: {
  checked: boolean; label: string; onChange: (next: boolean) => void;
}): ReactNode {
  return createElement('button', {
    type: 'button', role: 'switch', 'aria-checked': checked, 'aria-label': label,
    className: 'imqb2-switch',
    onClick: () => { onChange(!checked); },
  }, createElement('span', { className: 'imqb2-switch-thumb' }));
}

/** 访问模式分段选择（官方 SegmentedControl 结构：CSS 变量定位滑动指示器） */
function Segmented({ value, options, onChange, label }: {
  value: AccessMode; options: ReadonlyArray<{ value: AccessMode; label: string }>;
  onChange: (next: AccessMode) => void; label: string;
}): ReactNode {
  const index = Math.max(0, options.findIndex((o) => o.value === value));
  const trackStyle = {
    '--imqb2-seg-count': options.length,
    '--imqb2-seg-index': index,
  } as CSSProperties;
  return createElement('div', { className: 'imqb2-seg', role: 'tablist', 'aria-label': label, style: trackStyle },
    createElement('span', { className: 'imqb2-seg-indicator' }),
    options.map((o) => createElement('button', {
      key: o.value, type: 'button', role: 'tab', 'aria-selected': o.value === value,
      className: 'imqb2-seg-tab', onClick: () => { onChange(o.value); },
    }, o.label)),
  );
}

/** 开关行（label 左 + Switch 右 + 可选 help） */
function SwitchRow({ label, help, checked, onChange }: {
  label: string; help?: string; checked: boolean; onChange: (next: boolean) => void;
}): ReactNode {
  return createElement('div', { className: 'imqb2-field' },
    createElement('div', { className: 'imqb2-head' },
      createElement('span', { className: 'imqb2-label' }, label),
      createElement(Switch, { checked, label, onChange }),
    ),
    help === undefined ? null : createElement('p', { className: 'imqb2-help' }, help),
  );
}

/** 文本行（label 上 + 输入下，与官方 fields 布局一致） */
function FieldRow({ label, help, value, placeholder, onChange }: {
  label: string; help?: string; value: string; placeholder?: string; onChange: (next: string) => void;
}): ReactNode {
  return createElement('div', { className: 'imqb2-field' },
    createElement('span', { className: 'imqb2-label' }, label),
    createElement('input', {
      className: 'imqb2-input', value, placeholder, spellCheck: false,
      onChange: (event: ChangeEvent<HTMLInputElement>) => { onChange(event.currentTarget.value); },
    }),
    help === undefined ? null : createElement('p', { className: 'imqb2-hint' }, help),
  );
}

/** 多行文本行 */
function AreaRow({ label, help, value, rows, onChange }: {
  label: string; help?: string; value: string; rows?: number; onChange: (next: string) => void;
}): ReactNode {
  return createElement('div', { className: 'imqb2-field' },
    createElement('span', { className: 'imqb2-label' }, label),
    createElement('textarea', {
      className: 'imqb2-input imqb2-textarea', value, rows: rows ?? 3,
      onChange: (event: ChangeEvent<HTMLTextAreaElement>) => { onChange(event.currentTarget.value); },
    }),
    help === undefined ? null : createElement('p', { className: 'imqb2-hint' }, help),
  );
}

/** 访问模式分段选择行 */
function SegmentedRow({ label, help, value, options, onChange }: {
  label: string; help?: string; value: AccessMode;
  options: ReadonlyArray<{ value: AccessMode; label: string }>; onChange: (next: AccessMode) => void;
}): ReactNode {
  return createElement('div', { className: 'imqb2-field' },
    createElement('div', { className: 'imqb2-head' },
      createElement('span', { className: 'imqb2-label' }, label),
      createElement(Segmented, { value, options, onChange, label }),
    ),
    help === undefined ? null : createElement('p', { className: 'imqb2-hint' }, help),
  );
}

type AccessMode = AccessControlWire['c2cMode'];

const MODE_OPTIONS: ReadonlyArray<{ value: AccessMode; label: string }> = [
  { value: 'open', label: '所有人' },
  { value: 'allowlist', label: '白名单' },
  { value: 'disabled', label: '禁用' },
];

/** 深比较（表单值与初始回显值的 dirty 判断） */
function shallowEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * 配置面板主体。
 *
 * 保存仅提交变更键（服务端按白名单合并），保存成功后提示
 * HMR 重载语义（进行中的机器人会话将重置）。
 */
/** 好感度配置缺省值（profile 尚未写入 favorability 时的表单初值） */
const DEFAULT_FAVORABILITY: FavorabilityWire = {
  enabled: false,
  basePrompt: '',
  rules: [],
  everyXRounds: 5,
  maxDelta: 3,
  debugPassword: 'root',
};

/** 好感度档位行：阈值输入 + 提示词 + 删除 */
function RuleRow({ index, rule, onPatch, onRemove }: {
  index: number;
  rule: FavorabilityRuleWire;
  onPatch: (next: FavorabilityRuleWire) => void;
  onRemove: () => void;
}): ReactNode {
  return createElement('div', { className: 'imqb2-favrule' },
    createElement('div', { className: 'imqb2-favrule-head' },
      createElement('span', { className: 'imqb2-label' }, `规则 ${index + 1} · 好感度 >`),
      createElement('input', {
        className: 'imqb2-input imqb2-favrule-min',
        type: 'number',
        min: 0,
        value: String(rule.min ?? 0),
        onChange: (event: ChangeEvent<HTMLInputElement>) => {
          onPatch({ ...rule, min: Math.max(0, Math.floor(Number(event.currentTarget.value) || 0)) });
        },
      }),
      createElement('button', { type: 'button', className: 'imqb2-favrule-del', onClick: onRemove }, '删除'),
    ),
    createElement('textarea', {
      className: 'imqb2-input imqb2-textarea',
      rows: 2,
      placeholder: '命中本档时追加的提示词（留空则不注入）',
      value: rule.prompt ?? '',
      onChange: (event: ChangeEvent<HTMLTextAreaElement>) => {
        onPatch({ ...rule, prompt: event.currentTarget.value });
      },
    }),
  );
}

/**
 * 服务暂停面板 —— 管理员在调试期间关停机器人的消息接收。
 *
 * 与上面的配置表单**完全独立**：状态是运行时数据（service-pause.json），
 * 走 /qqbot/im-qqbot/pause 读写，改它不触发 HMR 重载、不打断进行中的会话。
 * 聊天里没有任何指令能改它，普通用户无法自行解除暂停。
 */
function PausePanel(): ReactNode {
  const [state, setState] = useState<PauseStateWire | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; message: string } | null>(null);
  const [allowText, setAllowText] = useState('');
  const [pick, setPick] = useState('');

  useEffect(() => {
    let stopped = false;
    fetch(PAUSE_PATH, { cache: 'no-store' })
      .then(async (res) => {
        const body = (await res.json().catch(() => ({}))) as { state?: PauseStateWire };
        if (stopped) return;
        if (body.state !== undefined) {
          setState(body.state);
          setAllowText(body.state.allow.join('\n'));
          setPick(body.state.known.find((k) => !k.paused)?.key ?? '');
        }
        else {
          setNote({ ok: false, message: '服务暂停状态加载失败' });
        }
      })
      .catch((err: unknown) => {
        if (!stopped) setNote({ ok: false, message: err instanceof Error ? err.message : String(err) });
      });
    return () => { stopped = true; };
  }, []);

  const send = useCallback((patch: PauseUpdateWire, okMessage: string): void => {
    if (busy) return;
    setBusy(true);
    setNote(null);
    fetch(PAUSE_PATH, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(patch),
    })
      .then(async (res) => {
        const body = (await res.json().catch(() => ({}))) as PauseActionResponse;
        if (res.ok && body.ok === true && body.state !== undefined) {
          setState(body.state);
          setAllowText(body.state.allow.join('\n'));
          setNote({ ok: true, message: okMessage });
        }
        else {
          setNote({ ok: false, message: body.error ?? `HTTP ${res.status}` });
        }
      })
      .catch((err: unknown) => { setNote({ ok: false, message: err instanceof Error ? err.message : String(err) }); })
      .finally(() => { setBusy(false); });
  }, [busy]);

  if (state === null) {
    return createElement('div', { className: 'imqb2-form' },
      createElement('div', { className: 'imqb2-group-title' }, '服务暂停'),
      createElement('p', { className: 'imqb2-hint' }, note?.message ?? '正在加载…'),
    );
  }

  return createElement('div', { className: 'imqb2-form' },
    createElement('div', { className: 'imqb2-group-title' }, '服务暂停'),
    createElement(SwitchRow, {
      label: '暂停接收消息',
      checked: state.global,
      help: '开启后，除放行名单外所有人发来的消息都会收到「⏸️ 服务暂停」，不建会话、不进历史。调试期间用；放行名单不受影响。',
      onChange: (v) => { send({ global: v }, v ? '已暂停接收消息' : '已恢复接收消息'); },
    }),
    createElement(AreaRow, {
      label: '放行名单',
      help: '每行一个 openid。暂停期间这些账号仍可正常对话（调试时留给自己和测试号）。',
      rows: 3,
      value: allowText,
      onChange: (v) => { setAllowText(v); },
    }),
    createElement('button', {
      type: 'button', className: 'imqb2-save', disabled: busy,
      onClick: () => {
        send({ allow: allowText.split('\n').map((s) => s.trim()).filter(Boolean) }, '放行名单已保存');
      },
    }, '保存放行名单'),

    createElement('div', { className: 'imqb2-group-title' }, '单个会话暂停'),
    createElement('p', { className: 'imqb2-fav-help' },
      '只停某一个会话/群，其余照常。优先级：放行名单 > 全局暂停 > 单会话暂停。'),
    state.sessions.length === 0
      ? createElement('p', { className: 'imqb2-hint' }, '当前没有单独暂停的会话')
      : state.sessions.map((key) => {
          const known = state.known.find((k) => k.key === key);
          return createElement('div', { key, className: 'imqb2-head' },
            createElement('span', { className: 'imqb2-label' }, known?.label ?? key),
            createElement('button', {
              type: 'button', className: 'imqb2-favrule-del', disabled: busy,
              onClick: () => { send({ sessions: { [key]: false } }, '已恢复该会话'); },
            }, '恢复'),
          );
        }),
    createElement('div', { className: 'imqb2-field' },
      createElement('div', { className: 'imqb2-head' },
        createElement('span', { className: 'imqb2-label' }, '选择会话'),
      ),
      createElement('select', {
        className: 'imqb2-input',
        value: pick,
        disabled: state.known.length === 0,
        onChange: (event: ChangeEvent<HTMLSelectElement>) => { setPick(event.currentTarget.value); },
      }, state.known.length === 0
        ? createElement('option', { value: '' }, '暂无已知会话')
        : state.known.map((k) => createElement('option', { key: k.key, value: k.key },
            `${k.label}${k.paused ? '（已暂停）' : ''}`))),
      createElement('button', {
        type: 'button', className: 'imqb2-save', disabled: busy || pick === '',
        onClick: () => { if (pick !== '') send({ sessions: { [pick]: true } }, '已暂停该会话'); },
      }, '暂停该会话'),
    ),
    note !== null
      ? createElement('p', { className: `imqb2-note${note.ok ? ' imqb2-note--ok' : ' imqb2-note--error'}` },
          (note.ok ? '' : '⚠️ ') + note.message)
      : null,
  );
}

export function ConfigPanel(props?: { bindPhase?: string }): ReactNode {
  useConfigPanelStyles();
  const [initial, setInitial] = useState<ConfigWire | null>(null);
  const [form, setForm] = useState<ConfigWire | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  // 绑定相位变化时重拉配置（扫码落库的白名单等新值）
  const bindPhase = props?.bindPhase;

  useEffect(() => {
    let stopped = false;
    void fetch(BIND_CONFIG_PATH, { cache: 'no-store' })
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const body = (await res.json()) as { config: ConfigWire };
        if (stopped) return;
        setInitial(body.config);
        setForm(body.config);
      })
      .catch((err: unknown) => {
        if (!stopped) setLoadError(err instanceof Error ? err.message : String(err));
      });
    return () => { stopped = true; };
  }, [bindPhase]);

  const patch = useCallback(<K extends keyof ConfigWire>(key: K, value: ConfigWire[K]): void => {
    setForm((current) => current === null ? current : { ...current, [key]: value });
    setResult(null);
  }, []);

  const submit = useCallback((event: FormEvent): void => {
    event.preventDefault();
    if (busy || initial === null || form === null) return;
    const changed: Record<string, unknown> = {};
    for (const key of Object.keys(form) as Array<keyof ConfigWire>) {
      if (!shallowEqual(form[key], initial[key])) {
        changed[key] = form[key];
      }
    }
    if (Object.keys(changed).length === 0) return;

    // 白名单编辑期间保留原始换行/空行（textarea 可正常回车），提交时才规范化
    if (changed.access !== undefined) {
      const a = changed.access as AccessControlWire;
      changed.access = {
        ...a,
        c2cAllow: a.c2cAllow.map((s) => s.trim()).filter(Boolean),
        groupAllow: a.groupAllow.map((s) => s.trim()).filter(Boolean),
      };
    }

    setBusy(true);
    void fetch(BIND_CONFIG_PATH, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(changed),
    })
      .then(async (res) => {
        const body = (await res.json().catch(() => ({}))) as { ok?: boolean; message?: string; error?: string };
        if (res.ok && body.ok === true) {
          setResult({ ok: true, message: body.message ?? '配置已保存，插件将自动重载' });
          setInitial(form);
          return;
        }
        setResult({ ok: false, message: body.error ?? `保存失败（HTTP ${res.status}）` });
      })
      .catch((err: unknown) => {
        setResult({ ok: false, message: err instanceof Error ? err.message : String(err) });
      })
      .finally(() => { setBusy(false); });
  }, [busy, form, initial]);

  if (loadError !== null) {
    return createElement('p', { className: 'imqb2-hint', style: { padding: '12px 0' } },
      `配置加载失败：${loadError}`);
  }
  if (initial === null || form === null) {
    return createElement('p', { className: 'imqb2-hint', style: { padding: '12px 0' } }, '正在加载配置…');
  }

  const dirty = (Object.keys(form) as Array<keyof ConfigWire>).some((key) => !shallowEqual(form[key], initial[key]));
  const access: AccessControlWire = form.access ?? { c2cMode: 'open', c2cAllow: [], groupMode: 'open', groupAllow: [] };
  const fav: FavorabilityWire = form.favorability ?? DEFAULT_FAVORABILITY;
  const patchFav = (next: FavorabilityWire): void => { patch('favorability', next); };

  return createElement(Fragment, null,
    createElement(PausePanel),
    createElement('form', { className: 'imqb2-form', onSubmit: submit },
    createElement('div', { className: 'imqb2-group-title' }, '服务范围'),
    createElement(SegmentedRow, {
      label: '私聊', value: access.c2cMode, options: MODE_OPTIONS,
      onChange: (v) => { patch('access', { ...access, c2cMode: v }); },
    }),
    access.c2cMode === 'allowlist'
      ? createElement(AreaRow, {
          label: '私聊白名单', help: '请输入用户 openid，多个请换行输入', rows: 3,
          value: access.c2cAllow.join('\n'),
          onChange: (v) => { patch('access', { ...access, c2cAllow: v.split('\n').map((s) => s.trim()) }); },
        })
      : null,
    createElement(SegmentedRow, {
      label: '群聊', value: access.groupMode, options: MODE_OPTIONS,
      onChange: (v) => { patch('access', { ...access, groupMode: v }); },
    }),
    access.groupMode === 'allowlist'
      ? createElement(AreaRow, {
          label: '群聊白名单', help: '请输入群 openid，多个请换行输入', rows: 3,
          value: access.groupAllow.join('\n'),
          onChange: (v) => { patch('access', { ...access, groupAllow: v.split('\n').map((s) => s.trim()) }); },
        })
      : null,

    createElement('div', { className: 'imqb2-group-title' }, '基础设置'),
    createElement(SwitchRow, {
      label: '群聊仅回复 @机器人的消息', checked: form.requireMention ?? true,
      help: '开启后，机器人仅可回复 @机器人的群聊消息',
      onChange: (v) => { patch('requireMention', v); },
    }),
    createElement(SwitchRow, {
      label: '流式输出', checked: form.streaming ?? true,
      help: '回复内容分段实时推送到聊天',
      onChange: (v) => { patch('streaming', v); },
    }),
    createElement(SwitchRow, {
      label: '显示工具调用结果', checked: form.showToolResults ?? false,
      help: '在聊天中展示 agent 工具调用的结构化结果',
      onChange: (v) => { patch('showToolResults', v); },
    }),

    createElement('div', { className: 'imqb2-group-title' }, '模型'),
    createElement(FieldRow, {
      label: 'Provider', value: form.provider ?? '', placeholder: '留空继承宿主默认',
      onChange: (v) => { patch('provider', v); },
    }),
    createElement(FieldRow, {
      label: 'Model', value: form.model ?? '', placeholder: '留空继承宿主默认',
      onChange: (v) => { patch('model', v); },
    }),
    createElement(FieldRow, {
      label: 'Preset', value: form.preset ?? '', placeholder: 'Agent preset id',
      onChange: (v) => { patch('preset', v); },
    }),

    createElement('div', { className: 'imqb2-group-title' }, '个性化提示词'),
    createElement(AreaRow, {
      label: '群聊额外 system prompt', value: form.groupPrompt ?? '',
      onChange: (v) => { patch('groupPrompt', v); },
    }),
    createElement(AreaRow, {
      label: '私聊额外 system prompt', value: form.directPrompt ?? '',
      onChange: (v) => { patch('directPrompt', v); },
    }),

    createElement('div', { className: 'imqb2-group-title' }, '好感度'),
    createElement(SwitchRow, {
      label: '启用好感度',
      checked: fav.enabled ?? false,
      help: '按会话记分；基础提示词始终生效，追加提示词按档位命中（好感度 > 阈值），命中最高档、低档作废',
      onChange: (v) => { patchFav({ ...fav, enabled: v }); },
    }),
    createElement(AreaRow, {
      label: '基础提示词',
      help: '无论什么好感度都会追加',
      rows: 3,
      value: fav.basePrompt ?? '',
      onChange: (v) => { patchFav({ ...fav, basePrompt: v }); },
    }),
    createElement(FieldRow, {
      label: '每 X 轮由 AI 决定升降',
      help: '0 = 关闭自动升降；AI 的升降只做记录，不发给用户',
      value: String(fav.everyXRounds ?? 5),
      onChange: (v) => { patchFav({ ...fav, everyXRounds: Math.max(0, Math.floor(Number(v) || 0)) }); },
    }),
    createElement(FieldRow, {
      label: '单次升降幅度上限',
      help: 'AI 单次最多涨/跌多少（好感度不会低于 0）',
      value: String(fav.maxDelta ?? 3),
      onChange: (v) => { patchFav({ ...fav, maxDelta: Math.max(0, Math.floor(Number(v) || 0)) }); },
    }),
    createElement(FieldRow, {
      label: '调试口令',
      help: '聊天里发 #root@口令 进入好感度调试（+5h / -3h 直接加减）；只能在本面板修改，会话里改不了',
      value: fav.debugPassword ?? 'root',
      onChange: (v) => { patchFav({ ...fav, debugPassword: v }); },
    }),
    createElement('div', { className: 'imqb2-group-title' }, '追加提示词档位'),
    (fav.rules ?? []).map((rule, index) => createElement(RuleRow, {
      key: index,
      index,
      rule,
      onPatch: (next: FavorabilityRuleWire) => {
        const rules = (fav.rules ?? []).slice();
        rules[index] = next;
        patchFav({ ...fav, rules });
      },
      onRemove: () => {
        patchFav({ ...fav, rules: (fav.rules ?? []).filter((_, i) => i !== index) });
      },
    })),
    createElement('button', {
      type: 'button',
      className: 'imqb2-fav-add',
      onClick: () => { patchFav({ ...fav, rules: [...(fav.rules ?? []), { min: 0, prompt: '' }] }); },
    }, '点击添加你的规则'),
    createElement('p', { className: 'imqb2-fav-help' }, '好感度 > 阈值 时该档生效；同时命中多档只用最高档，低档作废。提示词留空则不注入。'),

    form.cwd !== undefined
      ? createElement('div', { className: 'imqb2-field' },
          createElement('div', { className: 'imqb2-head' },
            createElement('span', { className: 'imqb2-label' }, 'Agent 工作目录'),
            createElement('span', { className: 'imqb2-hint' }, '只读'),
          ),
          createElement('p', { className: 'imqb2-readonly' }, form.cwd),
        )
      : null,

    createElement('div', { className: 'imqb2-footer' },
      result !== null
        ? createElement('p', { className: `imqb2-note${result.ok ? ' imqb2-note--ok' : ' imqb2-note--error'}` },
            (result.ok ? '' : '⚠️ ') + result.message)
        : dirty
          ? createElement('p', { className: 'imqb2-note' }, '保存后插件将重载，进行中的机器人会话将重置')
          : createElement('p', { className: 'imqb2-note' }),
      createElement('button', { className: 'imqb2-save', type: 'submit', disabled: busy || !dirty },
        busy ? '正在保存…' : '保存'),
    ),
    ),
  );
}
