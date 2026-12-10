import { createApp } from 'vue'
import { createPinia } from 'pinia'
import ElementPlus from 'element-plus'
import zhCn from 'element-plus/es/locale/lang/zh-cn'
import 'element-plus/dist/index.css'
import 'virtual:uno.css'
import './styles/main.css'
import App from './App.vue'
import router from './router'
import { applyWorkItemMeta, type WorkItemMetaConfig } from '@proj-manager/shared'

/**
 * 工作项「类型 / 完成状态」是可配置的：首屏挂载前先把服务端配置套到共享枚举表上，
 * 之后所有模板与下拉复用同一份数据（applyWorkItemMeta 是原地刷新，引用不变）。
 */
async function bootstrapMeta() {
  try {
    const res = await fetch('/api/work-item-meta')
    if (!res.ok) return
    const config = (await res.json()) as WorkItemMetaConfig
    applyWorkItemMeta(config)
  } catch {
    // 拉不到就用内置默认值，不影响进入系统
  }
}

async function bootstrap() {
  await bootstrapMeta()
  const app = createApp(App)
  app.use(createPinia())
  app.use(router)
  app.use(ElementPlus, { locale: zhCn })
  app.mount('#app')
}

void bootstrap()
