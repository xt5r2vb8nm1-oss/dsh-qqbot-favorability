/**
 * 端内绑定协议 —— 宿主路由与客户端面板的共享契约
 *
 * 类型与路径常量的唯一事实源：宿主（setup/bind-routes.ts）与浏览器
 * （client/bind-page.ts）各自 import，杜绝两端协议漂移。
 * 本模块必须保持纯类型 + 纯常量（零 node 依赖、零副作用）：
 * 客户端 tsdown 构建会将其内联进 bundle。
 */

/** 状态查询（绑定页轮询） */
export const BIND_STATE_PATH = '/qqbot/im-qqbot/bind';

/** 刷新二维码（绑定页按钮） */
export const BIND_REFRESH_PATH = '/qqbot/im-qqbot/bind/refresh';

/** 手动填写/编辑凭据（绑定页表单） */
export const BIND_MANUAL_PATH = '/qqbot/im-qqbot/bind/manual';

/** 解绑：移除已保存凭据，回到绑定流程 */
export const BIND_UNBIND_PATH = '/qqbot/im-qqbot/bind/unbind';

/** 配置读写（设置面板表单） */
export const BIND_CONFIG_PATH = '/qqbot/im-qqbot/config';


/** 服务暂停读写（设置面板「服务暂停」区块） */
export const PAUSE_PATH = '/qqbot/im-qqbot/pause';

/** 服务暂停状态（GET 回显形态） */
export interface PauseStateWire {
  global: boolean;
  /** 已暂停的 sessionKey 列表 */
  sessions: string[];
  /** 暂停期间放行的 senderId */
  allow: string[];
  /** 本 bot 见过的会话（供面板选择要暂停哪一个） */
  known: Array<{ key: string; label: string; paused: boolean }>;
}

/** pause POST 请求体（三者皆可选，只提交要改的） */
export interface PauseUpdateWire {
  global?: boolean;
  /** key → 是否暂停；false 表示恢复 */
  sessions?: Record<string, boolean>;
  /** 直接替换放行名单 */
  allow?: string[];
}

/** pause 操作响应 */
export interface PauseActionResponse {
  ok: boolean;
  state?: PauseStateWire;
  error?: string;
}

/** 线上协议（HTTP 路由序列化形态） */
export type BindStateWire =
  | { phase: 'starting' }
  | { phase: 'waiting'; url: string; qrSvg?: string; issuedAt: number }
  | { phase: 'saving' }
  | { phase: 'failed'; reason: string }
  | { phase: 'bound'; appId: string };

/** manual / unbind 操作的统一响应 */
export interface BindActionResponse {
  ok: boolean;
  message?: string;
  error?: string;
}
