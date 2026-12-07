// 插件前端入口：宿主 import() 本模块后调用 mount(container, api)，卸载时调用 unmount(container)。

import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ApiProvider } from './ApiContext';
import { App } from './App';
import type { PluginAPI } from './host';
// ?inline 把 CSS 作为字符串导入，不额外输出 .css 文件
import stylesRaw from './styles.css?inline';

const STYLE_ID = 'cga-plugin-styles';
if (typeof document !== 'undefined' && !document.getElementById(STYLE_ID)) {
  const el = document.createElement('style');
  el.id = STYLE_ID;
  el.textContent = stylesRaw;
  document.head.appendChild(el);
}

const roots = new WeakMap<HTMLElement, Root>();

export function mount(container: HTMLElement, api: PluginAPI): void {
  let root = roots.get(container);
  if (!root) {
    root = createRoot(container);
    roots.set(container, root);
  }
  root.render(
    <React.StrictMode>
      <ApiProvider api={api}>
        <App />
      </ApiProvider>
    </React.StrictMode>,
  );
}

export function unmount(container: HTMLElement): void {
  roots.get(container)?.unmount();
  roots.delete(container);
}
