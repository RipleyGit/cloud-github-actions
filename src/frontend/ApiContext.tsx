import React, { createContext, useContext } from 'react';
import type { PluginAPI } from './host';

const ApiContext = createContext<PluginAPI | null>(null);

export const ApiProvider: React.FC<{ api: PluginAPI; children: React.ReactNode }> = ({ api, children }) => (
  <ApiContext.Provider value={api}>{children}</ApiContext.Provider>
);

export function useApi(): PluginAPI {
  const api = useContext(ApiContext);
  if (!api) throw new Error('useApi must be used inside ApiProvider');
  return api;
}
