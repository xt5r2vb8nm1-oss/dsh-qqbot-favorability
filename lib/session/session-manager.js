/**
 * SessionManager — 管理 QQ peer → dsh Agent 的映射和生命周期
 *
 * sessionKey 格式: `qqbot:${appId}:${kind}:${peerId}`
 *   - c2c:   peerId = senderId (用户 openid)
 *   - group: peerId = groupOpenid
 *
 * sessionKey → sessionId 的映射存于 prefs（`model-prefs.json`），新会话 id 由
 * `mintSessionId()` 铸造（`session-` + UUID，与宿主一致）。0.5.x 的 SHA-256 确定性
 * 派生 id 仅用于探测存量会话并迁移，不再用于新建——确定性 id 跨进程必然相同，
 * 两个进程各自新建会把同一 id 写入不同 project 目录。
 *
 * 支持 agent-presets 系统：通过 setup hook 在 create/resume 时
 * 挂载 preset（工具集、prompt sections 等），实现场景化配置。
 */
import { legacyDerivedSessionId, mintSessionId } from "./session-id.js";
import { SessionId } from '@deepseek-ai/dsh-session';
import { BlockAssembler, createUserMessage } from '@deepseek-ai/dsh-llm';
import { createHostAdapter } from "../host/adapter.js";
import { mkdirSync } from 'node:fs';
import { resolveAgentCwd } from "../shared/dirs.js";
import { ModelResolver } from "../model/model-resolver.js";
import { IdleEvictor } from "./idle-evictor.js";
import { appendDecisionLog, bumpRounds, getScore, pickTier, resetFavorability, setScore } from "../features/favorability.js";
/** ManualCompactionError 各 code 的友好提示 */
const COMPACTION_ERROR_HINTS = {
    busy: '压缩服务忙，请稍后重试',
    cancelled: '压缩已取消',
    changed: '历史在压缩过程中发生变化，请重试',
    commit: '压缩提交失败',
    persistence: '压缩完成但保存失败',
};
/**
 * reset() 等待 agent 回到 idle 的上限。
 *
 * cancel() 之后 turn 会以 interrupted 收尾并 flush 出站流，正常在毫秒~秒级完成；
 * 15s 是「明显异常」的判定线——超时说明这轮没收敛，宁可放弃重置也不拆会话。
 */
const RESET_IDLE_TIMEOUT_MS = 15_000;
/** 复刻宿主 latestCompletedPrefixBoundary：最后一个 turn/end 起到下一 turn 开始前的边界 */
export function latestCompletedPrefixBoundary(events) {
    const list = events;
    let lastTurnEndSeq;
    for (let i = list.length - 1; i >= 0; i -= 1) {
        const candidate = list[i];
        if (candidate?.type === 'turn/end') {
            lastTurnEndSeq = candidate.seq;
            break;
        }
    }
    if (lastTurnEndSeq === undefined)
        return undefined;
    let boundary = lastTurnEndSeq;
    for (const next of list.slice(boundary + 1)) {
        if (next.type === 'turn/start'
            || (next.type === 'user/message' && next.surfaceOp === 'append')
            || next.type === 'agent/inbox/spliced')
            break;
        if (next.seq !== undefined)
            boundary = next.seq;
    }
    return boundary;
}
export class SessionManager {
    sessions = new Map();
    /**
     * 同 key 正在进行的 getOrCreate（singleflight）。
     *
     * 斜杠命令与待答问题截获位于 concurrencyGuard 之前（见 gateway/middleware-setup），
     * 与普通消息不串行：同 key 并发进入会各自 resume/create，产出两个 agent，
     * 后写入 sessions 的覆盖前者且前者无人 dispose（泄漏）。
     */
    inflight = new Map();
    /** 正在执行 reset() 的 key：斜杠命令先于 concurrencyGuard，防同 key 并发重置 */
    resetting = new Set();
    evictor;
    modelResolver;
    ctx;
    host;
    agents;
    config;
    logger;
    /** 由 bootstrap 注入的问答通道（ask_user_question → QQ），会话回收时清理其待答问题 */
    questionChannel;
    /** 由 bootstrap 注入的审批通道（approval/request → QQ），会话回收时清理其待批审批 */
    approvalChannel;
    constructor(ctx, agents, config, logger) {
        this.ctx = ctx;
        this.agents = agents;
        this.config = config;
        this.logger = logger;
        this.host = createHostAdapter(ctx, logger);
        this.logger.info(`host adapter capabilities: ${this.host.capabilities.join(', ')}`);
        this.modelResolver = new ModelResolver(ctx, config, logger);
        this.evictor = new IdleEvictor(this.sessions, config.sessionIdleTimeout, (key, record) => {
            this.logger.info(`evicting idle session: key=${key}`);
            this.sessions.delete(key);
            record.agent.cancel({ kind: 'user' });
            void record.handle.dispose().catch(() => { });
            // 回收会话时统一清理其待答问题/待批审批，避免 pending 悬挂泄漏
            this.questionChannel?.cancelPending(key);
            this.approvalChannel?.cancelPending(key);
        });
        this.registerScopePromptInjection();
    }
    /**
     * 通过 system-prompt/assemble waterfall 注入群聊/私聊额外 system prompt，
     * 以及好感度的基础提示词 + 命中档位的追加提示词。
     *
     * 该事件在每次 turn 构建 request 时触发；此处按会话 scope（群聊/私聊）
     * 追加对应的额外 prompt section。会话尚未建立（首次 assemble）或未配置
     * 额外 prompt 时原样返回，不做改动。
     */
    registerScopePromptInjection() {
        const assemble = async (_assembly, context, next) => {
            const assembled = await next();
            if (!context.agent)
                return assembled;
            const record = this.findByAgent(context.agent);
            if (!record)
                return assembled;
            const base = assembled.sections ?? [];
            const sections = [...base];
            const prompt = record.scope === 'group' ? this.config.groupPrompt : this.config.directPrompt;
            if (prompt)
                sections.push({ name: 'qqbot:scope-prompt', order: 90, text: prompt });
            const favorability = this.favorabilityPrompt(record);
            if (favorability)
                sections.push({ name: 'qqbot:favorability-prompt', order: 91, text: favorability });
            if (sections.length === base.length)
                return assembled;
            return { ...assembled, sections };
        };
        this.ctx.on('system-prompt/assemble', assemble);
    }
    // ── 好感度 ──
    /**
     * 组装好感度提示词：基础提示词（任何好感度都生效）+ 命中最高档的追加提示词。
     * 未启用 / 两段都为空时返回 undefined（不追加 section）。
     */
    favorabilityPrompt(record) {
        const fav = this.config.favorability;
        if (!fav?.enabled)
            return undefined;
        const score = getScore(record.sessionKey, 0);
        const parts = [];
        if (fav.basePrompt?.trim())
            parts.push(fav.basePrompt.trim());
        const tier = pickTier(fav.rules ?? [], score);
        if (tier?.prompt?.trim())
            parts.push(tier.prompt.trim());
        return parts.length > 0 ? parts.join('\n\n') : undefined;
    }
    /** 记录对话内容到会话内滚动缓冲（供 AI 评定升降时读取，最多保留 24 条） */
    pushTranscript(record, role, text) {
        if (!this.config.favorability?.enabled || !text)
            return;
        const transcript = record.transcript ?? (record.transcript = []);
        transcript.push({ role, text: String(text).slice(0, 1500) });
        while (transcript.length > 24)
            transcript.shift();
    }
    /**
     * 一轮对话结束：轮数 +1；每 X 轮交给 AI 决定一次升降。
     * AI 的结果只写分数与决定日志，不产生任何发给用户的消息。
     */
    async noteFavorabilityRound(record) {
        const fav = this.config.favorability;
        if (!fav?.enabled)
            return;
        const every = Math.floor(Number(fav.everyXRounds) || 0);
        if (every <= 0)
            return;
        const rounds = bumpRounds(record.sessionKey);
        if (rounds % every !== 0)
            return;
        try {
            await this.runFavorabilityDecision(record, fav);
        }
        catch (err) {
            this.logger.warn(`im-qqbot: 好感度 AI 评定失败: ${err instanceof Error ? err.message : String(err)}`);
        }
    }
    /** 调用一次内部 LLM（不发给用户）评定升降，结果落盘 + 决定日志 */
    async runFavorabilityDecision(record, fav) {
        const llm = typeof this.ctx?.get === 'function' ? this.ctx.get('llm') : undefined;
        if (!llm || typeof llm.stream !== 'function') {
            this.logger.warn('im-qqbot: llm 服务不可用，跳过好感度评定');
            return;
        }
        const route = this.modelResolver.resolveDefault();
        if (!route?.provider || !route?.model) {
            this.logger.warn('im-qqbot: 无法解析默认模型，跳过好感度评定');
            return;
        }
        const score = getScore(record.sessionKey, 0);
        const maxDelta = Math.max(0, Math.floor(Number(fav.maxDelta) || 0));
        const rules = (fav.rules ?? [])
            .map((rule) => `- 好感度 > ${rule.min}`)
            .join('\n') || '（未配置档位）';
        const transcript = (record.transcript ?? [])
            .map((entry) => `${entry.role === 'user' ? '用户' : '机器人'}：${entry.text}`)
            .join('\n') || '（暂无对话记录）';
        const prompt = [
            '你是好感度评定器。根据下面的对话，判断用户与机器人的关系温度，给出一次好感度调整。',
            '关系升温（聊得来、被夸、互动热络）→ 给正数；关系降温（冷淡、敷衍、不耐烦、吵架、把机器人当工具人、爱答不理）→ 给负数；没变化 → 给 0。',
            '必须如实升降，不许只涨不跌；负数是正常且常见的输出。',
            `当前好感度：${score}`,
            `档位规则（仅参考，不影响本次调整）：\n${rules}`,
            `调整范围：-${maxDelta} ~ ${maxDelta}（正数=升高，负数=降低），也可以为 0（维持不变）；好感度最低为 0。`,
            '只输出一行 JSON，格式：{"delta": <整数>, "reason": "<不超过30字的理由>"}，不要输出任何其他内容。',
            '对话记录：',
            transcript,
        ].join('\n');
        const message = createUserMessage({
            content: [{ type: 'text', text: prompt }],
            source: { kind: 'plugin:dsh-im-qqbot' },
        });
        const signal = AbortSignal.timeout(60000);
        const assembler = new BlockAssembler();
        for await (const chunk of llm.stream({
            provider: route.provider,
            model: route.model,
            messages: [message],
            maxTokens: 200,
            signal,
        })) {
            assembler.push(chunk);
        }
        const text = assembler.blocks()
            .filter((block) => block.type === 'text')
            .map((block) => block.text)
            .join(' ')
            .trim();
        let delta = 0;
        let reason = '(未解析到 JSON)';
        const matched = text.match(/\{[\s\S]*\}/);
        if (matched) {
            try {
                const parsed = JSON.parse(matched[0]);
                const value = Number(parsed.delta);
                if (Number.isFinite(value))
                    delta = Math.trunc(value);
                if (typeof parsed.reason === 'string' && parsed.reason.trim())
                    reason = parsed.reason.trim().slice(0, 100);
            }
            catch {
                delta = 0;
                reason = '(JSON 解析失败)';
            }
        }
        delta = Math.max(-maxDelta, Math.min(maxDelta, delta));
        const before = score;
        const after = setScore(record.sessionKey, Math.max(0, before + delta));
        appendDecisionLog({
            key: record.sessionKey,
            before,
            delta: after - before,
            after,
            reason,
            model: `${route.provider}/${route.model}`,
        });
        this.logger.info(`im-qqbot: 好感度评定 key=${record.sessionKey} ${before} → ${after}（${reason}）`);
    }
    /**
     * 动态获取 agentPresets 服务（可选，未注入时返回 undefined）
     */
    getPresetsService() {
        try {
            return this.ctx.get('agentPresets');
        }
        catch {
            return undefined;
        }
    }
    /**
     * 从 session 持久化 header 读 session 当初的 preset（started 锁定语义）。
     * 读不到（服务缺失 / session 不存在 / 未记录 agentPreset）返回 undefined。
     */
    async resolvePersistedPreset(sessionId) {
        return (await this.host.sessionHeader(sessionId))?.agentPreset;
    }
    // ── 模型相关（委托给 ModelResolver） ──
    getEffectiveModel(scope, peerId) {
        return this.modelResolver.getEffectiveRoute(this.sessionKey(scope, peerId));
    }
    /**
     * 获取指定 peer 的生效 preset（per-peer 覆盖 > config.preset）
     */
    getEffectivePreset(scope, peerId) {
        return this.getEffectivePresetByKey(this.sessionKey(scope, peerId));
    }
    /** 按 sessionKey 解析生效 preset */
    getEffectivePresetByKey(key) {
        return this.modelResolver.getPreset(key) ?? this.config.preset;
    }
    /**
     * 列出所有可用 preset（/preset 命令用）
     */
    async listPresets() {
        const presets = this.getPresetsService();
        if (!presets)
            return [];
        try {
            const list = await presets.list();
            return list.map((p) => ({ id: p.id, name: p.name, description: p.description }));
        }
        catch (err) {
            this.logger.warn(`list presets failed: ${err instanceof Error ? err.message : String(err)}`);
            return [];
        }
    }
    /**
     * 切换模型（fork + 重建会话，保留历史）
     */
    async setModelOverride(scope, peerId, route) {
        const key = this.sessionKey(scope, peerId);
        this.modelResolver.setOverride(key, route);
        const record = this.sessions.get(key);
        if (!record) {
            this.logger.info(`model pref saved (no active session): key=${key} → ${route.provider}/${route.model}`);
            return;
        }
        await this.rebuildSession(record, { route });
        this.logger.info(`model switched via fork: key=${key} → ${route.provider}/${route.model}`);
    }
    /**
     * 切换指定 peer 的 agent preset（per-peer 覆盖）
     *
     * 已开始的会话保持锁定（blank-session contract）：只持久化为新会话默认，
     * 不 fork/rebuild 当前会话，避免历史工具调用与新 preset 工具集冲突。
     */
    async setPresetOverride(scope, peerId, presetId) {
        const key = this.sessionKey(scope, peerId);
        // 1. 校验 preset 存在 + 可加载（broken 拒绝）
        const presets = this.getPresetsService();
        if (!presets)
            return { ok: false, reason: 'unavailable' };
        let resolved;
        try {
            resolved = await presets.resolve(presetId);
        }
        catch (err) {
            return { ok: false, reason: 'unknown-preset', message: err instanceof Error ? err.message : String(err) };
        }
        if (resolved.broken !== undefined) {
            return { ok: false, reason: 'broken', message: resolved.broken };
        }
        // 2. 持久化 per-peer 覆盖（新会话生效）
        this.modelResolver.setPreset(key, presetId);
        const hasActive = this.sessions.has(key);
        this.logger.info(`preset pref saved: key=${key} → ${presetId}${hasActive ? ' (active session locked, next session applies)' : ''}`);
        return { ok: true, presetId };
    }
    /**
     * 清除 per-peer preset 覆盖，回到 config.preset / 默认（新会话生效）
     */
    async clearPresetOverride(scope, peerId) {
        const key = this.sessionKey(scope, peerId);
        this.modelResolver.clearPreset(key);
        this.logger.info(`preset pref cleared: key=${key} (next session applies)`);
        return { ok: true };
    }
    /**
     * fork + 重建会话（保留历史，换 model）
     *
     * options.route 缺省时沿用当前生效值。preset 沿用当前生效 preset（getEffectivePresetByKey）。
     * fork 不可用或失败时降级为 dispose（下次消息重建）。
     */
    async rebuildSession(record, options) {
        const key = record.sessionKey;
        // 对齐宿主官方 fork（commands.fork）：buildForkSeed 产物原样作 seed，
        // create 传 inheritedEventCount + isSeeded + parentSession
        const events = this.host.sessionEvents(record.agent.session);
        const boundary = latestCompletedPrefixBoundary(events);
        if (boundary === undefined) {
            this.logger.warn(`fork unavailable (no completed turn), fallback to dispose: key=${key}`);
            this.sessions.delete(key);
            record.agent.cancel({ kind: 'user' });
            await record.handle.dispose().catch(() => { });
            return;
        }
        const seed = await this.host.buildForkSeed(events, boundary);
        if (seed === undefined) {
            this.logger.warn(`fork seed unavailable (old host), fallback to dispose: key=${key}`);
            this.sessions.delete(key);
            record.agent.cancel({ kind: 'user' });
            await record.handle.dispose().catch(() => { });
            return;
        }
        const childId = SessionId(mintSessionId());
        const effectiveRoute = options.route ?? this.modelResolver.getEffectiveRoute(key);
        const composed = await this.composePreset(this.getEffectivePresetByKey(key));
        const created = await this.agents.create({
            sessionId: childId,
            seed,
            inheritedEventCount: boundary + 1,
            meta: {
                cwd: this.workspaceDir(),
                isSeeded: true,
                // 旧版宿主的 delivery 豁免要求 parentSession，新版忽略——都传
                parentSession: record.sessionId,
                ...(composed.agentPreset ? { agentPreset: composed.agentPreset } : {}),
            },
            ...(effectiveRoute ? { agentOptions: effectiveRoute } : {}),
            ...(composed.setup ? { setup: composed.setup } : {}),
        });
        this.modelResolver.setSessionId(key, childId);
        const oldHandle = record.handle;
        record.sessionId = childId;
        record.agent = created.agent;
        record.handle = created;
        record.agentPreset = composed.agentPreset;
        record.lastActivity = Date.now();
        void oldHandle.dispose().catch(() => { });
        this.logger.info(`session rebuilt via fork: key=${key} preset=${composed.agentPreset ?? 'none'} sessionId=${childId}`);
    }
    clearModelOverride(scope, peerId) {
        const key = this.sessionKey(scope, peerId);
        this.modelResolver.clearOverride(key);
        this.modelResolver.clearSessionId(key);
    }
    async listAvailableModels() {
        return this.modelResolver.listModels();
    }
    listProviders() {
        return this.modelResolver.listProviders();
    }
    // ── 会话状态 / 统计 ──
    getSessionRecord(scope, peerId) {
        return this.sessions.get(this.sessionKey(scope, peerId));
    }
    getStatus(scope, peerId) {
        const record = this.getSessionRecord(scope, peerId);
        const route = this.getEffectiveModel(scope, peerId);
        return {
            active: !!record,
            sessionId: record?.sessionId,
            provider: route?.provider,
            model: route?.model,
            preset: record?.agentPreset,
            lastActivity: record?.lastActivity,
            messageCount: this.countMessages(record),
        };
    }
    getTokenUsage(scope, peerId) {
        const record = this.getSessionRecord(scope, peerId);
        const stats = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
        if (!record)
            return stats;
        const events = this.host.sessionEvents(record.agent.session);
        if (!events)
            return stats;
        for (const event of events) {
            if (event.type !== 'assistant/message' || !event.usage)
                continue;
            stats.input += event.usage.input ?? 0;
            stats.output += event.usage.output ?? 0;
            stats.cacheRead += event.usage.cacheRead ?? 0;
            stats.cacheWrite += event.usage.cacheWrite ?? 0;
        }
        return stats;
    }
    exportMarkdown(scope, peerId) {
        const record = this.getSessionRecord(scope, peerId);
        if (!record)
            return '';
        const events = this.host.sessionEvents(record.agent.session);
        if (!events || events.length === 0)
            return '';
        const lines = [`# QQ 会话导出\n`, `> session: ${record.sessionId}\n`];
        for (const event of events) {
            if (event.type === 'user/message') {
                const text = extractMessageText(event.message);
                if (text)
                    lines.push(`## 用户\n\n${text}\n`);
            }
            else if (event.type === 'assistant/message') {
                const text = extractMessageText(event.message);
                if (text)
                    lines.push(`## 助手\n\n${text}\n`);
            }
        }
        return lines.join('\n');
    }
    countMessages(record) {
        if (!record)
            return 0;
        const events = this.host.sessionEvents(record.agent.session);
        if (!events)
            return 0;
        let count = 0;
        for (const event of events) {
            if (event.type === 'user/message' || event.type === 'assistant/message') {
                count += 1;
            }
        }
        return count;
    }
    // ── Session 生命周期管理 ──
    sessionKey(scope, peerId) {
        return `qqbot:${this.config.appId}:${scope}:${peerId}`;
    }
    /** prefs 命中沿用；miss 返回 0.5.x 派生候选，由 getOrCreate 按 resume 结果迁移或铸造 */
    currentSessionId(sessionKey) {
        return this.modelResolver.getSessionId(sessionKey) ?? legacyDerivedSessionId(sessionKey);
    }
    /** 候选命中后落盘，后续永远走 prefs */
    persistSessionId(sessionKey, sessionId) {
        if (this.modelResolver.getSessionId(sessionKey) !== sessionId) {
            this.modelResolver.setSessionId(sessionKey, sessionId);
        }
    }
    async composePreset(presetId) {
        const presets = this.getPresetsService();
        if (!presets)
            return {};
        try {
            const resolved = await presets.resolve(presetId);
            const resolvedId = resolved.id;
            return {
                agentPreset: resolvedId,
                setup: async (agentCtx) => {
                    await presets.mount(agentCtx, resolvedId);
                },
            };
        }
        catch (err) {
            this.logger.warn(`im-qqbot: preset ${presetId ?? '(default)'} unavailable: ${err instanceof Error ? err.message : String(err)} — using host composition`);
            return {};
        }
    }
    /** 获取或恢复或创建会话（get → resume → create）；同 key 并发合并为一次 */
    async getOrCreate(scope, peerId, senderId, replyTarget) {
        const key = this.sessionKey(scope, peerId);
        const existing = this.sessions.get(key);
        if (existing) {
            existing.replyTarget = replyTarget;
            existing.lastActivity = Date.now();
            return existing;
        }
        // singleflight：同 key 并发复用同一次 resume/create，后到者只更新回复目标
        const pending = this.inflight.get(key);
        if (pending) {
            const shared = await pending;
            shared.replyTarget = replyTarget;
            shared.lastActivity = Date.now();
            return shared;
        }
        const task = this.openSession(key, scope, peerId, senderId, replyTarget);
        this.inflight.set(key, task);
        try {
            return await task;
        }
        finally {
            this.inflight.delete(key);
        }
    }
    /** getOrCreate 的实际打开流程（已通过 singleflight 保证同 key 串行） */
    async openSession(key, scope, peerId, senderId, replyTarget) {
        const route = this.modelResolver.getEffectiveRoute(key);
        // prefs 命中 = 已知存量会话；miss 时取 0.5.x 派生 id 仅作存量探测候选，不用于新建
        const candidateIsLegacy = this.modelResolver.getSessionId(key) === undefined;
        let sessionId = SessionId(this.currentSessionId(key));
        this.logger.info(`getOrCreate: key=${key} route=${route ? `${route.provider}/${route.model}` : 'host-default'} sessionId=${sessionId}`);
        let agent;
        let handle;
        let agentPreset;
        const live = this.agents.get(sessionId);
        if (live) {
            agent = live;
            this.persistSessionId(key, sessionId);
            this.logger.info(`reusing live agent: key=${key}`);
        }
        else {
            // preset 只解析一次：resume/create 共用同一组合，避免重复 resolve/mount 目录。
            // 优先 session 当初的 preset（started 锁定语义），无则用当前 effective preset。
            const presetId = (await this.resolvePersistedPreset(sessionId)) ?? this.getEffectivePresetByKey(key);
            const composed = await this.composePreset(presetId);
            agentPreset = composed.agentPreset;
            try {
                const resumeRoute = this.modelResolver.getResumeRoute(key);
                const resumed = await this.agents.resume({
                    resumeSessionId: sessionId,
                    ...(resumeRoute ? { agentOptions: resumeRoute } : {}),
                    ...(composed.setup ? { setup: composed.setup } : {}),
                });
                agent = resumed.agent;
                handle = resumed;
                // 0.5.x 迁移：候选命中老会话，沿用并落盘
                this.persistSessionId(key, sessionId);
                this.logger.info(`resumed session: key=${key} preset=${agentPreset ?? 'none'} route=${resumeRoute ? `${resumeRoute.provider}/${resumeRoute.model}` : 'session-own'}`);
            }
            catch (err) {
                if (!(await this.mayCreateAfterResumeFailure(key, sessionId, err)))
                    throw err;
                sessionId = this.resolveCreateId(key, sessionId, candidateIsLegacy);
                const created = await this.agents.create({
                    sessionId,
                    meta: {
                        cwd: this.workspaceDir(),
                        ...(agentPreset ? { agentPreset } : {}),
                    },
                    ...(route ? { agentOptions: route } : {}),
                    ...(composed.setup ? { setup: composed.setup } : {}),
                });
                agent = created.agent;
                handle = created;
                this.persistSessionId(key, sessionId);
                this.logger.info(`created new session: key=${key} sessionId=${sessionId} preset=${agentPreset ?? 'none'}`);
            }
        }
        const record = {
            sessionKey: key,
            sessionId,
            agent,
            handle: handle ?? { agent, dispose: async () => { } },
            replyTarget,
            scope,
            peerId,
            senderId,
            lastActivity: Date.now(),
            agentPreset,
        };
        this.sessions.set(key, record);
        return record;
    }
    /**
     * resume 失败后是否允许首次创建。
     *
     * 只有「会话确实不在盘上」才可创建：损坏/占用/后端故障沿用同一 id 重建，会把
     * 同一 sessionId 写进多个 project 目录，宿主 `list()` 随后报 duplicate，会话
     * 列表整体打不开（对齐宿主 `restoreOrCreateConfigured` 的 fail-loud 语义）。
     *
     * @returns 允许创建返回 true；拒绝时已记录 warn，调用方应抛出原 resume 错误。
     */
    async mayCreateAfterResumeFailure(key, sessionId, resumeError) {
        const context = `key=${key} sessionId=${sessionId} resumeErr=${errorText(resumeError)}`;
        let exists;
        try {
            exists = await this.host.sessionExists(sessionId);
        }
        catch (probeError) {
            // 求证本身失败（持久化后端故障）：无法断言不在盘上，按存在处理
            this.logger.warn(`refusing to recreate session, existence unknown: ${context} probeErr=${errorText(probeError)}`);
            return false;
        }
        if (exists === true) {
            this.logger.warn(`refusing to recreate existing session: ${context}`);
            return false;
        }
        if (exists === undefined) {
            // 宿主无 sessionPersistence.stat：没有求证手段，只能按 resume 结果创建（= 修复前行为）
            this.logger.warn(`creating session without existence check (host lacks sessionPersistence.stat): ${context}`);
        }
        return true;
    }
    /**
     * 确认候选会话缺失后决定用哪个 id 新建。
     *
     * - resume 等待期间 prefs 被并发改写（`/new` 换新会话）：采用 prefs 的最新 id，
     *   否则内存与 prefs 指向不同会话，重启后用户被切走；
     * - 候选来自 0.5.x 确定性派生：一律铸造新 id，确定性 id 不进入新建路径；
     * - 候选来自 prefs 且确认缺失：沿用该 id 新建，prefs 无需改写。
     */
    resolveCreateId(key, candidate, candidateIsLegacy) {
        const latest = this.modelResolver.getSessionId(key);
        if (latest !== undefined && latest !== candidate) {
            this.logger.info(`adopting concurrently written session id: key=${key} sessionId=${latest}`);
            return SessionId(latest);
        }
        if (candidateIsLegacy) {
            const minted = SessionId(mintSessionId());
            this.logger.info(`migrated to minted session id: key=${key} sessionId=${minted}`);
            return minted;
        }
        return candidate;
    }
    findBySessionId(sessionId) {
        for (const record of this.sessions.values()) {
            if (record.sessionId === sessionId)
                return record;
        }
        return undefined;
    }
    findByAgent(agent) {
        for (const record of this.sessions.values()) {
            if (record.agent === agent)
                return record;
        }
        return undefined;
    }
    async remove(scope, peerId) {
        const key = this.sessionKey(scope, peerId);
        const record = this.sessions.get(key);
        this.modelResolver.setSessionId(key, mintSessionId());
        if (!record)
            return;
        this.sessions.delete(key);
        record.agent.cancel({ kind: 'user' });
        await record.handle.dispose().catch(() => { });
        this.logger.info(`session removed: key=${key}`);
    }
    /**
     * 重置对话：清空当前会话历史（换新 sessionId），**不删除任何会话**。
     *
     * 与 remove()（`/new`）的差别在于「怎么拆」，这也是本方法存在的理由：
     * 直接删会话 / 拆会话会在 turn 进行中把 agent 拆掉——出站流与 session 追加
     * 仍指向已被移除的 session，触发宿主侧异常（即「删会话导致 QQ bot 触发 bug」）。
     * reset() 因此：
     *
     * 1. 先等同 key 的 getOrCreate 收敛（singleflight），避免刚建好的会话被漏掉；
     * 2. cancel 后**有界等待** agent 回到 idle，等不到就整体放弃（返回 busy），
     *    绝不留下「拆了一半」的会话；
     * 3. 顺带清理待答问题 / 待批审批（remove() 漏掉的一步，idle-evictor 有做），
     *    避免 pending 悬挂泄漏；
     * 4. 最后才换新 sessionId——**旧会话文件原样留在盘上，不做任何删除**，
     *    从根上避开「删会话」这条会触发 bug 的路径。
     *
     * 语义上历史已被清空：下一条消息走 getOrCreate → resume 未命中 → 用新 id
     * 建空会话，模型看不到任何旧上下文。旧产物只是被弃用，不再被引用。
     *
     * @returns ok=true 时带新 sessionId；ok=false 时 reason 为 'busy'（正在生成，
     *   或并发重置中）——此时会话**未被改动**，可稍后重试。
     */
    async reset(scope, peerId) {
        const key = this.sessionKey(scope, peerId);
        if (this.resetting.has(key))
            return { ok: false, reason: 'busy' };
        this.resetting.add(key);
        try {
            // 1) 等在途的 getOrCreate 落定，否则它随后 persistSessionId 会把新 id 冲掉
            const pending = this.inflight.get(key);
            if (pending) {
                try {
                    await pending;
                }
                catch { /* 打开失败不阻断重置 */ }
            }
            const record = this.sessions.get(key);
            if (record) {
                // 2) 收敛：中止本轮 → 有界等待 idle。等不到就不动任何东西
                record.agent.cancel({ kind: 'user' });
                if (!(await awaitIdle(record.agent, RESET_IDLE_TIMEOUT_MS))) {
                    this.logger.warn(`reset declined (still running): key=${key}`);
                    return { ok: false, reason: 'busy' };
                }
                // 3) 清挂起的问答 / 审批
                this.questionChannel?.cancelPending(key);
                this.approvalChannel?.cancelPending(key);
                // 4) 摘除 + 释放（此时已 idle，不会打断出站流）
                if (this.sessions.get(key) === record)
                    this.sessions.delete(key);
                await record.handle.dispose().catch(() => { });
            }
            else {
                this.questionChannel?.cancelPending(key);
                this.approvalChannel?.cancelPending(key);
            }
            // 5) 换新 id：旧会话文件保留（不删除 → 不触发删会话的 bug）
            const nextId = mintSessionId();
            this.modelResolver.setSessionId(key, nextId);
            // 6) 好感度一并归零 —— 「重置」= 彻底重来：上下文和关系温度一起清，
            //    否则新会话顶着旧分数起步，档位提示词对不上刚重置的对话。
            //    分数与轮数一次落盘同时清零（见 resetFavorability 的说明）。
            const favorability = resetFavorability(key);
            if (favorability.changed) {
                appendDecisionLog({
                    key,
                    before: favorability.before,
                    delta: -favorability.before,
                    after: 0,
                    reason: '随对话重置(/重置对话)',
                    model: '-',
                });
            }
            this.logger.info(`session reset: key=${key} → ${nextId} (hadSession=${record !== undefined} favorability=${favorability.before}→0)`);
            return { ok: true, sessionId: nextId, hadSession: record !== undefined, favorability };
        }
        finally {
            this.resetting.delete(key);
        }
    }
    /** Agent 工作目录：显式配置优先，缺省独立目录 ~/.dsh-qqbot/workspace（不随宿主进程 cwd） */
    workspaceCache;
    workspaceDir() {
        if (this.workspaceCache)
            return this.workspaceCache;
        const dir = resolveAgentCwd(this.config.cwd);
        mkdirSync(dir, { recursive: true });
        this.workspaceCache = dir;
        return dir;
    }
    /**
     * 原地压缩当前会话历史（保留 sessionId，用摘要替换旧历史）。
     *
     * compaction 是 preset 作用域服务，经 host adapter 从会话 preset 解析，
     * 全局注册的部署再兜底。这是「压缩上下文」的语义，区别于 remove() 的「换新会话」。
     */
    async compact(scope, peerId, revive) {
        const key = this.sessionKey(scope, peerId);
        let record = this.sessions.get(key);
        if (!record) {
            // 无活跃会话（重启/闲置回收）时从磁盘拉起，历史在磁盘上仍可压缩
            if (!revive)
                return { ok: false, reason: 'no-session' };
            record = await this.getOrCreate(scope, peerId, revive.senderId, revive.replyTarget);
        }
        if (record.agent.status !== 'idle')
            return { ok: false, reason: 'busy' };
        const compaction = (await this.host.serviceFor(record.agent, 'compaction')
            ?? this.host.globalService('compaction'));
        if (!compaction)
            return { ok: false, reason: 'unavailable' };
        const route = this.modelResolver.getEffectiveRoute(key);
        const agentCtx = {
            session: record.agent.session,
            options: { provider: route?.provider, model: route?.model },
            runMaintenance: record.agent.runMaintenance.bind(record.agent),
        };
        try {
            const result = await compaction.compactNow(agentCtx, new AbortController().signal);
            if (result === null)
                return { ok: true, shadowed: 0, tokens: 0 };
            return { ok: true, shadowed: result.shadowedSeqs.length, tokens: result.shadowedTokenCount };
        }
        catch (err) {
            const code = err?.code;
            // summary = 摘要没有更小 = 历史不足以压缩，属正常结果而非失败
            if (code === 'summary') {
                return { ok: true, shadowed: 0, tokens: 0 };
            }
            // 其他 ManualCompactionError 预期失败，给友好文案（debug 记录，不 warn 刷屏）
            if (code !== undefined && code in COMPACTION_ERROR_HINTS) {
                this.logger.debug(`compact declined: key=${key} code=${code}`);
                return { ok: false, reason: 'failed', message: COMPACTION_ERROR_HINTS[code] };
            }
            const message = err instanceof Error ? err.message : String(err);
            this.logger.warn(`compact failed: key=${key} err=${message}`);
            return { ok: false, reason: 'failed', message };
        }
    }
    async disposeAll() {
        this.evictor.dispose();
        const records = [...this.sessions.values()];
        this.sessions.clear();
        for (const record of records) {
            record.agent.cancel({ kind: 'user' });
        }
        await Promise.allSettled(records.map((r) => r.handle.dispose()));
        this.logger.info(`all sessions disposed (count=${records.length})`);
    }
    get size() {
        return this.sessions.size;
    }
}
/** 错误文案（日志用） */
function errorText(err) {
    return err instanceof Error ? err.message : String(err);
}
/**
 * 有界等待 agent 回到 idle（已 idle 立即 true）。
 *
 * whenIdle() 在被 cancel 的轮次上仍会随 turn 收敛而 resolve；异常按已收敛处理
 * （与 transport/inbound 的 await 语义一致）——超时才是「还没停」的唯一判据。
 *
 * @returns true = 已 idle；false = 超时仍在 running
 */
async function awaitIdle(agent, timeoutMs) {
    if (agent.status !== 'running')
        return true;
    let timer;
    try {
        return await Promise.race([
            agent.whenIdle().then(() => true, () => true),
            new Promise((resolve) => {
                timer = setTimeout(() => resolve(false), timeoutMs);
            }),
        ]);
    }
    finally {
        if (timer !== undefined)
            clearTimeout(timer);
    }
}
/** 从消息对象中提取纯文本（用于导出/统计） */
function extractMessageText(message) {
    const blocks = message?.content;
    if (!blocks || !Array.isArray(blocks))
        return '';
    const parts = [];
    for (const block of blocks) {
        if (block.type === 'text' && block.text) {
            parts.push(block.text);
        }
    }
    return parts.join('\n').trim();
}
//# sourceMappingURL=session-manager.js.map