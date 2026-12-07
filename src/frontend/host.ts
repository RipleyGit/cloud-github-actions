// 宿主传给 mount(container, api) 的对象。字段以宿主源码 src/modules/plugins/PluginTabContent.tsx 为准。

export interface HostContext {
  theme: 'dark' | 'light';
  /** name 是宿主的 projectId；path 取 fullPath || path || ''，可能为空字符串 */
  project: { name: string; path: string } | null;
  session: { id: string; title: string } | null;
}

export interface PluginAPI {
  readonly context: HostContext;
  /** 非 2xx 时抛出 `RPC error <status>` 且丢弃响应体，所以后端预期内的错误都用 200 返回 */
  rpc(method: string, path: string, body?: unknown): Promise<unknown>;
  /** 新版宿主回调时传入最新 context，旧版不传参数，回调里要回退读取 api.context */
  onContextChange(cb: (ctx?: HostContext) => void): () => void;
}
