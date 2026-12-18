/**
 * 好感度（favorability）— 按会话记分、档位命中、AI 决定日志
 *
 * 存储：~/.dsh-qqbot/favorability.json（单文件整读整写）
 *   key = sessionKey（`qqbot:${appId}:${scope}:${peerId}`），appId 前缀天然
 *   隔离多个 bot 实例，8080/8081/bot3 各记各的分。
 *
 * 决定日志：~/.dsh-qqbot/favorability-log.jsonl（追加写，一行一条）
 *   AI 的升降只落这里，不发给用户。
 *
 * 档位规则：`score > rule.min` 命中，取命中里 min 最大的一档；
 * 低档自动作废（>40 用提示词二，提示词一不再使用）。
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PLUGIN_HOME } from '../shared/dirs.js';

/** 分数文件（按会话记分） */
const STORE_PATH = resolve(PLUGIN_HOME, 'favorability.json');
/** AI 决定流水（只记录，不外发） */
const LOG_PATH = resolve(PLUGIN_HOME, 'favorability-log.jsonl');

/** 懒加载缓存；文件被外部改动后不自动重读（单进程写者，够用） */
let cache;

function ensureDir() {
    if (!existsSync(PLUGIN_HOME)) {
        mkdirSync(PLUGIN_HOME, { recursive: true });
    }
}

/** 读整个分数表（损坏/缺失时返回空表，不抛） */
export function readStore() {
    if (cache !== undefined) return cache;
    try {
        const parsed = existsSync(STORE_PATH) ? JSON.parse(readFileSync(STORE_PATH, 'utf8')) : {};
        cache = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    }
    catch {
        cache = {};
    }
    return cache;
}

function flush() {
    ensureDir();
    const tmp = `${STORE_PATH}.tmp`;
    writeFileSync(tmp, JSON.stringify(cache ?? {}, null, 2), 'utf8');
    renameSync(tmp, STORE_PATH);
}

/** 会话当前好感度（无记录时返回起始分） */
export function getScore(key, startScore = 0) {
    const entry = readStore()[key];
    return typeof entry?.score === 'number' ? entry.score : startScore;
}

/** 写回好感度（下限 0） */
export function setScore(key, score) {
    const store = readStore();
    const next = Math.max(0, Math.round(score));
    store[key] = { score: next, updatedAt: Date.now() };
    flush();
    return next;
}

/** 会话已累计对话轮数 */
export function getRounds(key) {
    const entry = readStore()[key];
    return typeof entry?.rounds === 'number' ? entry.rounds : 0;
}

/** 轮数 +1 并落盘，返回新轮数 */
export function bumpRounds(key) {
    const store = readStore();
    const entry = store[key] ?? { score: 0 };
    entry.rounds = (typeof entry.rounds === 'number' ? entry.rounds : 0) + 1;
    entry.updatedAt = Date.now();
    store[key] = entry;
    flush();
    return entry.rounds;
}

/**
 * 重置会话好感度：分数与轮数一并归零。
 *
 * 与 `setScore(key, 0)` 的区别：一次落盘同时清掉 `rounds`，避免「分数归零、
 * 轮数还在」导致 `everyXRounds` 的下一次 AI 评定时机错位。
 * 无记录时不动文件（返回 changed=false），不制造空条目。
 *
 * @returns before=重置前分数，after 恒为 0，changed=是否真的写过
 */
export function resetFavorability(key) {
    const store = readStore();
    const entry = store[key];
    const before = typeof entry?.score === 'number' ? entry.score : 0;
    const rounds = typeof entry?.rounds === 'number' ? entry.rounds : 0;
    const changed = before !== 0 || rounds !== 0;
    if (changed) {
        store[key] = { score: 0, rounds: 0, updatedAt: Date.now() };
        flush();
    }
    return { before, after: 0, rounds, changed };
}

/**
 * 档位命中：取 `score > min` 的最高档；无命中返回 null。
 * @param {{min:number, prompt:string}[]} rules
 * @param {number} score
 */
export function pickTier(rules, score) {
    if (!Array.isArray(rules) || rules.length === 0) return null;
    let hit = null;
    for (const rule of rules) {
        const min = Number(rule?.min);
        if (!Number.isFinite(min)) continue;
        if (score > min && (hit === null || min > Number(hit.min))) hit = rule;
    }
    return hit;
}

/** 追加一条 AI 决定记录（ts/key/before/delta/after/reason/model） */
export function appendDecisionLog(entry) {
    try {
        ensureDir();
        appendFileSync(LOG_PATH, `${JSON.stringify({ ts: new Date().toISOString(), ...entry })}\n`, 'utf8');
    }
    catch {
        // 日志失败不影响主流程
    }
}

// ── 好感度调试模式（#root@口令）──
/**
 * 调试口令 —— 只能改这里，会话里无法更改。
 * 改完重启插件生效。
 */
export const DEBUG_PASSWORD = 'root';
/** 调试口令前缀（发 `#root@口令` 进入/退出） */
export const DEBUG_PREFIX = '#root@';
/** 处于调试模式的会话（内存态，进程重启/会话回收后需重新进入） */
const debugSessions = new Set();

/** 进入调试模式 */
export function enterDebug(key) {
    debugSessions.add(key);
}

/** 退出调试模式 */
export function exitDebug(key) {
    debugSessions.delete(key);
}

/** 是否处于调试模式 */
export function isDebug(key) {
    return debugSessions.has(key);
}
