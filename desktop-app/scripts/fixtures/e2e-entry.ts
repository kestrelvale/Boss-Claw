// E2E 夹具入口：只把真实生产代码的「控制平面」暴露给 Node 侧驱动，不改任何业务逻辑。
export { installControlRuntime } from '@/lib/controlRuntime';
export { registerBrowser, unregisterBrowser, getBrowser } from '@/lib/browserRegistry';
export { useSettingsStore } from '@/store/useSettingsStore';
export { useDataStore } from '@/store/useDataStore';
export { useAppStore } from '@/store/useAppStore';
export { useAutoChatStore } from '@/store/useAutoChatStore';
export { checkDeliveryGuards } from '@/lib/bossclaw/safety';
