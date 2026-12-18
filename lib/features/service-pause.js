/**
 * 服务暂停 —— 管理员在调试期间关停机器人的消息接收
 *
 * 存储：~/.dsh-qqbot/service-pause.json（单文件整读整写，与 favorability 同款）
 *   global   全局暂停开关（整个 bot 停收消息）
 *   sessions 按 sessionKey 的单会话暂停表（只停某一个会话/群）
 *   allow    放行名单：暂停期间仍可正常对话的 senderId（调试时留给自己和测试号）
 *
 * 判定顺序：**放行名单优先** → 全局暂停 → 单会话暂停。
 * 即名单里的人在任何暂停状态下都能用，这样「我边调试边自己测」不受影响。
 *
 * 管理面只有面板路由（/qqbot/im-qqbot/pause）；聊天里**没有任何指令**能改它，
 * 普通用户无法自行解除暂停。
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PLUGIN_HOME } from '../shared/dirs.js';

/** 暂停状态文件 */
const STORE_PATH = resolve(PLUGIN_HOME, 'service-pause.json');

/** 懒加载缓存；单进程写者，与 favorability 同一约定 */
let cache;

function ensureDir() {
    if (!existsSync(PLUGIN_HOME)) {
        mkdirSync(PLUGIN_HOME, { recursive: true });
    }
}

function emptyState() {
    return { global: false, sessions: {}, allow: [] };
}

/** 外部手改过文件时的容错规范化：坏字段一律降级为默认值，不抛 */
function normalize(parsed) {
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
        return emptyState();
    const sessions = {};
    if (parsed.sessions && typeof parsed.sessions === 'object' && !Array.isArray(parsed.sessions)) {
        for (const [key, value] of Object.entries(parsed.sessions)) {
            if (value === true)
                sessions[key] = true;
        }
    }
    const allow = Array.isArray(parsed.allow)
        ? parsed.allow.filter((x) => typeof x === 'string' && x.length > 0)
        : [];
    return { global: parsed.global === true, sessions, allow };
}

/** 读整个暂停状态（损坏/缺失时返回默认值，不抛） */
export function readPauseState() {
    if (cache !== undefined)
        return cache;
    try {
        const parsed = existsSync(STORE_PATH) ? JSON.parse(readFileSync(STORE_PATH, 'utf8')) : {};
        cache = normalize(parsed);
    }
    catch {
        cache = emptyState();
    }
    return cache;
}

function flush() {
    ensureDir();
    const tmp = `${STORE_PATH}.tmp`;
    writeFileSync(tmp, JSON.stringify(cache ?? emptyState(), null, 2), 'utf8');
    renameSync(tmp, STORE_PATH);
}

/** senderId 是否在放行名单里 */
export function isAllowed(senderId) {
    return typeof senderId === 'string' && senderId.length > 0 && readPauseState().allow.includes(senderId);
}

/**
 * 是否应当拦截这条消息。
 *
 * @param input.sessionKey 当前会话 key（单会话暂停用）
 * @param input.senderId   发送者 openid（放行名单用）
 * @returns true = 拦截并回「服务暂停」
 */
export function shouldBlock({ sessionKey, senderId }) {
    const state = readPauseState();
    if (isAllowed(senderId))
        return false; // 名单优先：调试中自己永远能用
    if (state.global)
        return true;
    return sessionKey !== undefined && state.sessions[sessionKey] === true;
}

/** 全局暂停开关 */
export function setGlobalPaused(value) {
    const state = readPauseState();
    state.global = value === true;
    flush();
    return state.global;
}

/** 单会话暂停开关（true 暂停 / false 恢复） */
export function setSessionPaused(sessionKey, value) {
    const state = readPauseState();
    if (value === true)
        state.sessions[sessionKey] = true;
    else
        delete state.sessions[sessionKey];
    flush();
}

/** 整体替换放行名单（去空、去重） */
export function setAllow(list) {
    const state = readPauseState();
    state.allow = [...new Set((Array.isArray(list) ? list : [])
        .filter((x) => typeof x === 'string')
        .map((x) => x.trim())
        .filter((x) => x.length > 0))];
    flush();
    return [...state.allow];
}

/** 面板 GET 回显用的快照 */
export function pauseSnapshot() {
    const state = readPauseState();
    return {
        global: state.global,
        sessions: Object.keys(state.sessions),
        allow: [...state.allow],
    };
}
//# sourceMappingURL=service-pause.js.map
